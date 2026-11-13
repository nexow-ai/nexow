<script setup lang="ts">
// What the picked photos and videos will look like — shown in the composer before
// Post, straight from the local files (object URLs; nothing is uploaded until the
// post ships). One file gets a large preview; several make a grid with a counter.
// Every preview has its own remove button.
import { useObjectUrls } from '~/composables/community/useObjectUrls'

const props = defineProps<{
  files: File[]
  /** The draft's cap, for the "n / max" counter. */
  max: number
  disabled?: boolean
}>()

const emit = defineEmits<{ remove: [index: number] }>()

const { t } = useI18n({ useScope: 'global' })
const { urlFor } = useObjectUrls(toRef(props, 'files'))

const durations = ref(new Map<File, number>())

function isVideo(file: File): boolean {
  return file.type.startsWith('video/')
}

/** `#t=0.1` asks the browser for a real first frame instead of a black one. */
function videoSrc(file: File): string {
  const url = urlFor(file)
  return url ? `${url}#t=0.1` : ''
}

function onVideoMeta(file: File, event: Event) {
  const video = event.target as HTMLVideoElement
  if (!Number.isFinite(video.duration) || video.duration <= 0) return
  durations.value = new Map(durations.value).set(file, video.duration)
}

function formatDuration(seconds: number): string {
  const s = Math.round(seconds)
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

const single = computed(() => props.files.length === 1)
</script>

<template>
  <div v-if="files.length" class="composer-media mt-2" data-testid="composer-media">
    <div
      class="grid gap-1.5"
      :class="single ? 'grid-cols-1' : 'grid-cols-3 @xs/compose:grid-cols-4'"
    >
      <figure
        v-for="(file, index) in files"
        :key="`${file.name}-${file.size}-${file.lastModified}-${index}`"
        class="group relative m-0 overflow-hidden rounded-xl bg-elevated/60 ring-1 ring-inset ring-default"
        :class="single ? 'max-h-64' : 'aspect-square'"
        data-testid="composer-media-item"
      >
        <video
          v-if="isVideo(file)"
          :src="videoSrc(file)"
          class="h-full w-full bg-black"
          :class="single ? 'max-h-64 object-contain' : 'object-cover'"
          muted
          playsinline
          preload="metadata"
          @loadedmetadata="onVideoMeta(file, $event)"
        />
        <img
          v-else
          :src="urlFor(file)"
          :alt="file.name"
          class="h-full w-full"
          :class="single ? 'max-h-64 object-contain' : 'object-cover'"
        >
        <span
          v-if="isVideo(file)"
          class="pointer-events-none absolute bottom-1.5 left-1.5 flex items-center gap-0.5 rounded-full bg-black/55 px-1.5 py-0.5 text-[10px] font-semibold text-white backdrop-blur-sm"
        >
          <UIcon name="i-lucide-play" class="size-2.5" />
          <span v-if="durations.get(file)" class="tabular-nums">{{ formatDuration(durations.get(file)!) }}</span>
        </span>
        <button
          type="button"
          class="absolute right-1.5 top-1.5 flex size-6 items-center justify-center rounded-full bg-black/55 text-white backdrop-blur-sm transition-colors hover:bg-black/75 focus:outline-none focus-visible:ring-2 focus-visible:ring-white/70 disabled:opacity-50"
          :disabled="disabled"
          :aria-label="t('community.compose.removeMedia', { name: file.name })"
          @click="emit('remove', index)"
        >
          <UIcon name="i-lucide-x" class="size-3.5" />
        </button>
      </figure>
    </div>
    <p v-if="!single" class="mt-1 text-right text-[10px] tabular-nums text-dimmed">
      {{ t('community.compose.mediaCount', { n: files.length, max }) }}
    </p>
  </div>
</template>
