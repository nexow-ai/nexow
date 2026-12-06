<script setup lang="ts">
// A post's pictures and clips in the focus modal (PostCard): a snap carousel, where a
// picture opens the lightbox (the carousel crops, the lightbox shows it whole).
import type { ProfileFeedMedia } from '~/types/profileFeed'
import { firstFrameSrc, mediaPosterUrl } from '~/utils/community/postVideoPoster'

const props = defineProps<{
  media: ProfileFeedMedia[]
  authorName: string
}>()

const emit = defineEmits<{ open: [index: number] }>()

const { t } = useI18n({ useScope: 'global' })

function mediaAlt(item: ProfileFeedMedia, index: number): string {
  return `${props.authorName} media ${index + 1}: ${item.media_type}`
}

// Route horizontal mouse/trackpad scrolling to the media carousel explicitly —
// sideways gestures (trackpad swipe, tilt wheel, shift+wheel) must slide the
// carousel on every surface instead of bubbling to an ancestor scroller or the
// browser's back/forward swipe. Deltas are accumulated into one-figure steps:
// scroll-snap re-snaps programmatic scrolls immediately, so pixel-wise
// `scrollLeft +=` from a snap point always springs back (a 120px tick can
// never escape a ~590px-wide figure). Stepping a full figure per gesture works
// with the snap instead of fighting it. Vertical wheel keeps scrolling the feed.
let wheelAccum = 0
let wheelCooldownUntil = 0

function onMediaWheel(event: WheelEvent) {
  const el = event.currentTarget as HTMLElement
  if (el.scrollWidth <= el.clientWidth) return
  const horizontal = Math.abs(event.deltaX) > Math.abs(event.deltaY)
  const delta = horizontal ? event.deltaX : event.shiftKey ? event.deltaY : 0
  if (!delta) return
  const atStart = el.scrollLeft <= 0 && delta < 0
  const atEnd = el.scrollLeft + el.clientWidth >= el.scrollWidth - 1 && delta > 0
  if (atStart || atEnd) {
    wheelAccum = 0
    return
  }
  event.preventDefault()
  event.stopPropagation()
  const now = Date.now()
  if (now < wheelCooldownUntil) return
  wheelAccum += delta
  if (Math.abs(wheelAccum) < 50) return
  stepCarousel(el, wheelAccum > 0 ? 1 : -1)
  wheelAccum = 0
  wheelCooldownUntil = now + 350
}

/** Scroll to the exact offset of the previous/next figure — a snap position,
 *  so the snap engine agrees with the target instead of springing back. */
function stepCarousel(el: HTMLElement, dir: 1 | -1) {
  const children = [...el.children] as HTMLElement[]
  if (!children.length) return
  const base = children[0]!.offsetLeft
  const offsets = children.map((child) => child.offsetLeft - base)
  let index = 0
  for (let i = 1; i < offsets.length; i++) {
    if (Math.abs(offsets[i]! - el.scrollLeft) < Math.abs(offsets[index]! - el.scrollLeft)) index = i
  }
  const target = offsets[Math.min(offsets.length - 1, Math.max(0, index + dir))]!
  el.scrollTo({ left: target, behavior: 'smooth' })
}
</script>

<template>
  <div
    class="flex snap-x gap-2 overflow-x-auto pb-0"
    :class="media.length === 1 ? '' : 'scroll-px-1'"
    @wheel="onMediaWheel"
  >
    <figure
      v-for="(item, index) in media"
      :key="item.id"
      class="min-w-full snap-start overflow-hidden rounded-md bg-default"
      :class="media.length === 1 ? '' : 'sm:min-w-[82%]'"
    >
      <button
        v-if="item.media_type === 'image'"
        type="button"
        class="block w-full cursor-zoom-in"
        :aria-label="t('community.mediaViewer.open')"
        @click.stop="emit('open', index)"
      >
        <img
          :src="item.url"
          :alt="mediaAlt(item, index)"
          class="max-h-[min(28rem,70vw)] w-full object-cover"
          loading="lazy"
        >
      </button>
      <video
        v-else
        :src="mediaPosterUrl(item) ? item.url : firstFrameSrc(item.url)"
        :poster="mediaPosterUrl(item)"
        preload="metadata"
        class="max-h-[min(28rem,70vw)] w-full bg-black"
        controls
        playsinline
      />
    </figure>
  </div>
</template>
