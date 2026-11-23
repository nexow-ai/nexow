<script setup lang="ts">
// Fullscreen media viewer. Post cards render images object-cover so tiles keep
// their rhythm — THIS overlay is where a photo is finally shown whole:
// object-contain on a dim backdrop, ←/→ across the post's media, Esc or a
// backdrop click to leave. Teleported to <body> above the post modal (z-130);
// pointerdown is stopped at the root so Reka's outside-click dismiss doesn't
// also close the modal underneath.
import type { ProfileFeedMedia } from '~/types/profileFeed'
import { mediaPosterUrl } from '~/utils/community/postVideoPoster'

const props = defineProps<{
  media: ProfileFeedMedia[]
  modelValue: number
  showPost?: boolean
}>()

const emit = defineEmits<{
  'update:modelValue': [index: number]
  close: []
  showPost: []
}>()

const { t } = useI18n({ useScope: 'global' })

const current = computed(() => props.media[props.modelValue])
const many = computed(() => props.media.length > 1)
const player = ref<HTMLVideoElement | null>(null)
function pauseVideo() { player.value?.pause() }
watch(current, pauseVideo, { flush: 'pre' })
function onVisibility() { if (document.visibilityState !== 'visible') pauseVideo() }

function step(delta: number) {
  const n = props.media.length
  if (!n) return
  emit('update:modelValue', (props.modelValue + delta + n) % n)
}

// Capture-phase so Escape closes THIS layer only — the post modal's own
// Escape handling (Reka, document-level) must not fire from the same press.
function onKey(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    e.preventDefault()
    e.stopImmediatePropagation()
    emit('close')
  } else if (e.key === 'ArrowRight' && many.value) {
    e.stopImmediatePropagation()
    step(1)
  } else if (e.key === 'ArrowLeft' && many.value) {
    e.stopImmediatePropagation()
    step(-1)
  }
}

// Same for pointerdown: the lightbox is teleported to <body>, so every press in
// it is an "outside press" to the post modal's dismissable layer (document-level
// listener) — a backdrop click used to close BOTH layers and drop the user back
// on the page instead of the post. While the lightbox is up, no pointerdown may
// reach the layers below; our own close/nav run on `click`, which still fires.
function onPointerDown(e: Event) {
  e.stopImmediatePropagation()
}

// Host modals (PostModal) read this gate to suspend their own dismissal while
// the lightbox is up — closing it must land back on the post, not the page.
const lightboxDepth = useMediaLightboxDepth()

onMounted(() => {
  lightboxDepth.value++
  window.addEventListener('keydown', onKey, { capture: true })
  window.addEventListener('pointerdown', onPointerDown, { capture: true })
  document.addEventListener('visibilitychange', onVisibility)
})
onBeforeUnmount(() => {
  pauseVideo()
  lightboxDepth.value = Math.max(0, lightboxDepth.value - 1)
  window.removeEventListener('keydown', onKey, { capture: true })
  window.removeEventListener('pointerdown', onPointerDown, { capture: true })
  document.removeEventListener('visibilitychange', onVisibility)
})
</script>

<template>
  <Teleport to="body">
    <!-- pointer-events-auto: an open Reka modal locks <body> with
         pointer-events:none, and this overlay teleports into body — without the
         override every real click would pass straight through it (the boot
         splash's cookie-consent button hit the same lock). -->
    <div
      class="pointer-events-auto fixed inset-0 z-[200] flex items-center justify-center bg-black/85 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      :aria-label="t('community.mediaViewer.label')"
      @pointerdown.stop
      @mousedown.stop
      @click="emit('close')"
    >
      <img
        v-if="current?.media_type === 'image'"
        :src="current.url"
        :alt="t('community.mediaViewer.label')"
        class="max-h-[94vh] max-w-[94vw] select-none rounded-sm object-contain"
        @click.stop
      >
      <video
        v-else-if="current"
        ref="player"
        :key="current.id"
        :src="current.url"
        :poster="mediaPosterUrl(current)"
        class="max-h-[94vh] max-w-[94vw]"
        controls
        autoplay
        playsinline
        @click.stop
      />

      <button v-if="showPost" type="button" class="absolute left-4 top-4 rounded-full bg-black/60 px-3 py-2 text-sm text-white" @click.stop="emit('showPost')">{{ t('community.profileContent.showPost') }}</button>

      <button
        type="button"
        class="absolute right-4 top-4 flex size-9 items-center justify-center rounded-full bg-white/10 text-white transition-colors hover:bg-white/20"
        :aria-label="t('common.close')"
        @click.stop="emit('close')"
      >
        <UIcon name="i-lucide-x" class="size-5" />
      </button>

      <template v-if="many">
        <button
          type="button"
          class="absolute left-3 top-1/2 flex size-10 -translate-y-1/2 items-center justify-center rounded-full bg-white/10 text-white transition-colors hover:bg-white/20"
          :aria-label="t('community.mediaViewer.prev')"
          @click.stop="step(-1)"
        >
          <UIcon name="i-lucide-chevron-left" class="size-6" />
        </button>
        <button
          type="button"
          class="absolute right-3 top-1/2 flex size-10 -translate-y-1/2 items-center justify-center rounded-full bg-white/10 text-white transition-colors hover:bg-white/20"
          :aria-label="t('community.mediaViewer.next')"
          @click.stop="step(1)"
        >
          <UIcon name="i-lucide-chevron-right" class="size-6" />
        </button>
        <span class="absolute bottom-4 left-1/2 -translate-x-1/2 rounded-full bg-white/10 px-2.5 py-0.5 text-xs text-white">
          {{ modelValue + 1 }} / {{ media.length }}
        </span>
      </template>
    </div>
  </Teleport>
</template>
