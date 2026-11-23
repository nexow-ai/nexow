<script setup lang="ts">
// A post's photos and videos as a gallery that reads at a glance — one fills the
// width, two sit side by side, three are one big + two stacked, four or more are a
// 2×2 with "+N" on the last — instead of a sideways carousel that hid everything
// after the first picture.
//
// Tap opens the lightbox (where the photo appears whole); a DOUBLE tap likes the
// post instead (the single tap waits a beat so the two can't both fire).
import type { ProfileFeedMedia } from '~/types/profileFeed'
import { firstFrameSrc, mediaPosterUrl } from '~/utils/community/postVideoPoster'

const props = defineProps<{
  media: ProfileFeedMedia[]
  authorName: string
}>()

const emit = defineEmits<{
  open: [index: number]
  doubletap: []
}>()

const { t } = useI18n({ useScope: 'global' })

const DOUBLE_TAP_MS = 260
const MAX_TILES = 4

const shown = computed(() => props.media.slice(0, MAX_TILES))
const extra = computed(() => Math.max(0, props.media.length - MAX_TILES))
const count = computed(() => shown.value.length)

const gridClass = computed(() => {
  if (count.value <= 1) return 'grid-cols-1'
  if (count.value === 2) return 'grid-cols-2'
  return 'grid-cols-2 grid-rows-2'
})

function tileClass(index: number): string {
  if (count.value === 1) return ''
  if (count.value === 2) return 'aspect-[4/5]'
  if (count.value === 3) return index === 0 ? 'row-span-2' : 'aspect-[4/3]'
  return 'aspect-square'
}

let tapTimer: ReturnType<typeof setTimeout> | null = null
let lastTapAt = 0

function onTap(index: number) {
  const now = Date.now()
  if (now - lastTapAt < DOUBLE_TAP_MS) {
    lastTapAt = 0
    if (tapTimer) {
      clearTimeout(tapTimer)
      tapTimer = null
    }
    emit('doubletap')
    return
  }
  lastTapAt = now
  if (tapTimer) clearTimeout(tapTimer)
  tapTimer = setTimeout(() => {
    tapTimer = null
    emit('open', index)
  }, DOUBLE_TAP_MS)
}

onBeforeUnmount(() => {
  if (tapTimer) clearTimeout(tapTimer)
})

function alt(item: ProfileFeedMedia, index: number): string {
  return `${props.authorName} media ${index + 1}: ${item.media_type}`
}

/** With a stored poster the plain URL; without, the first-frame fragment (a black
 *  tile reads as broken). */
function videoSrc(item: ProfileFeedMedia): string {
  return mediaPosterUrl(item) ? item.url : firstFrameSrc(item.url)
}
</script>

<template>
  <div
    class="post-media-grid grid gap-1 overflow-hidden rounded-xl"
    :class="gridClass"
  >
    <figure
      v-for="(item, index) in shown"
      :key="item.id"
      class="relative min-h-0 overflow-hidden bg-elevated/60"
      :class="tileClass(index)"
    >
      <button
        v-if="item.media_type === 'image'"
        type="button"
        class="block size-full cursor-zoom-in"
        :aria-label="t('community.mediaViewer.open')"
        @click.stop="onTap(index)"
      >
        <img
          :src="item.url"
          :alt="alt(item, index)"
          class="size-full object-cover transition-transform duration-500 ease-out hover:scale-[1.02] motion-reduce:transition-none"
          :class="count === 1 ? 'max-h-[30rem]' : ''"
          loading="lazy"
          decoding="async"
        >
      </button>
      <video
        v-else
        :src="videoSrc(item)"
        :poster="mediaPosterUrl(item)"
        class="size-full bg-black object-cover"
        :class="count === 1 ? 'max-h-[30rem]' : ''"
        controls
        playsinline
        preload="metadata"
        @dblclick.prevent="emit('doubletap')"
      />
      <span
        v-if="index === shown.length - 1 && extra > 0"
        class="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/45 text-xl font-semibold text-white backdrop-blur-[1px]"
      >+{{ extra }}</span>
    </figure>
  </div>
</template>
