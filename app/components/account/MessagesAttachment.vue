<script setup lang="ts">
// One photo or video in a private message, shown through a signed URL from the
// private dm-media bucket. Sized from the dimensions recorded at upload so the
// thread does not jump when it loads.
import { computed, toRef } from 'vue'
import type { DmAttachment } from '~/utils/community/dmMedia'
import { formatDuration } from '~/utils/community/dmMedia'

const props = defineProps<{ attachment: DmAttachment }>()
const emit = defineEmits<{ 'media-load': [] }>()

const { t } = useI18n({ useScope: 'global' })
const { url, failed } = useDmMediaUrl(toRef(() => props.attachment.path))

const ratio = computed(() => {
  const { width, height } = props.attachment
  return width && height ? `${width} / ${height}` : '4 / 3'
})
const label = computed(() => props.attachment.kind === 'video'
  ? t('account.messages.attachmentVideo', {
      duration: props.attachment.duration ? formatDuration(props.attachment.duration) : ''
    })
  : t('account.messages.attachmentPhoto'))
</script>

<template>
  <div
    class="dm-attachment overflow-hidden rounded-lg border border-current/10 bg-elevated/40"
    :style="{ aspectRatio: ratio }"
  >
    <div
      v-if="failed"
      class="flex h-full w-full items-center justify-center gap-1.5 text-xs text-muted"
      role="img"
      :aria-label="label"
    >
      <UIcon :name="attachment.kind === 'video' ? 'i-lucide-video-off' : 'i-lucide-image-off'" class="size-4" />
      {{ t('account.messages.attachmentUnavailable') }}
    </div>
    <template v-else-if="url">
      <video
        v-if="attachment.kind === 'video'"
        :src="url"
        controls
        playsinline
        preload="metadata"
        class="h-full w-full object-cover"
        :aria-label="label"
        @loadedmetadata="emit('media-load')"
      />
      <a
        v-else
        :href="url"
        target="_blank"
        rel="noopener noreferrer"
        class="block h-full w-full"
      >
        <img
          :src="url"
          :alt="label"
          class="h-full w-full object-cover"
          loading="lazy"
          decoding="async"
          @load="emit('media-load')"
        >
      </a>
    </template>
    <div v-else class="nexow-skeleton h-full w-full animate-pulse" role="img" :aria-label="label" />
  </div>
</template>
