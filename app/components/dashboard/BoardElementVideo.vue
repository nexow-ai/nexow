<script setup lang="ts">
// An uploaded clip on the board (BoardElementBox). Native <video controls> would steal
// the canvas drag, so the clip stays pointer-inert behind its own quick play and chrome
// row until the native bar is asked for. The box toggles it (double-click, toolbar) via
// the exposed toggle(), and reads whether it plays through v-model:playing.
import { notify } from '~/utils/notify'

const props = defineProps<{
  src: string
  /** Deselecting the element pauses the clip and folds the native bar. */
  selected: boolean
}>()

const videoPlaying = defineModel<boolean>('playing', { default: false })

const { t } = useI18n({ useScope: 'global' })

const videoEl = ref<HTMLVideoElement | null>(null)
const videoControlsOpen = ref(false)
const videoLoop = ref(false)
const videoMuted = ref(false)
const VIDEO_CONTROLS_IDLE_MS = 2500
let videoControlsIdleTimer: ReturnType<typeof setTimeout> | null = null

function clearVideoControlsIdle() {
  if (videoControlsIdleTimer != null) {
    clearTimeout(videoControlsIdleTimer)
    videoControlsIdleTimer = null
  }
}

function closeVideoControls() {
  clearVideoControlsIdle()
  videoControlsOpen.value = false
}

function bumpVideoControlsActivity() {
  if (!videoControlsOpen.value) return
  clearVideoControlsIdle()
  videoControlsIdleTimer = setTimeout(closeVideoControls, VIDEO_CONTROLS_IDLE_MS)
}

function openVideoControls() {
  videoControlsOpen.value = true
  bumpVideoControlsActivity()
}

function onVideoPointerDown(e: PointerEvent) {
  if (!videoControlsOpen.value) return
  // Keep the drag gesture off the root while scrubbing / using native controls.
  e.stopPropagation()
  bumpVideoControlsActivity()
}

function onVideoPlay() {
  videoPlaying.value = true
  bumpVideoControlsActivity()
}
function onVideoPause() {
  videoPlaying.value = false
  bumpVideoControlsActivity()
}
function onVideoVolumeChange() {
  const el = videoEl.value
  if (el) videoMuted.value = el.muted || el.volume === 0
  bumpVideoControlsActivity()
}
function toggleVideoLoop() {
  videoLoop.value = !videoLoop.value
  if (videoEl.value) videoEl.value.loop = videoLoop.value
}
function toggleVideoMute() {
  const el = videoEl.value
  videoMuted.value = !videoMuted.value
  if (el) el.muted = videoMuted.value
}
async function toggleVideoPlayback() {
  const el = videoEl.value
  if (!el) return
  if (!el.paused) {
    el.pause()
    return
  }
  try {
    await el.play()
  } catch {
    // Some browsers reject unmuted play outside a clean user-activation chain;
    // retry muted (then restore) before surfacing failure.
    const wasMuted = el.muted
    try {
      el.muted = true
      await el.play()
      el.muted = wasMuted
    } catch {
      el.muted = wasMuted
      notify({ level: 'error', title: t('widget.board.playVideoError'), force: true })
    }
  }
}
watch(() => props.selected, (selected) => {
  if (!selected) {
    videoEl.value?.pause()
    closeVideoControls()
  }
})
onBeforeUnmount(closeVideoControls)

const videoChromeVisible = computed(() =>
  videoPlaying.value ? 'opacity-0 group-hover/board:opacity-100' : ''
)

defineExpose({ toggle: toggleVideoPlayback })
</script>

<template>
      <video
        ref="videoEl"
        :src="src"
        class="board-media h-full w-full object-contain"
        :class="videoControlsOpen ? 'pointer-events-auto' : 'pointer-events-none'"
        :controls="videoControlsOpen"
        :loop="videoLoop"
        :muted="videoMuted"
        playsinline
        preload="auto"
        draggable="false"
        @dragstart.prevent
        @play="onVideoPlay"
        @pause="onVideoPause"
        @ended="onVideoPause"
        @pointerdown="onVideoPointerDown"
        @pointermove="bumpVideoControlsActivity"
        @click="bumpVideoControlsActivity"
        @seeking="bumpVideoControlsActivity"
        @seeked="bumpVideoControlsActivity"
        @volumechange="onVideoVolumeChange"
      />
      <!-- Quick play when the native bar is collapsed. -->
      <button
        v-if="!videoControlsOpen"
        type="button"
        data-board-tool
        class="absolute left-1/2 top-1/2 z-10 flex size-12 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-black/60 text-white shadow-md backdrop-blur-sm transition hover:bg-black/75"
        :class="videoChromeVisible"
        :aria-label="videoPlaying ? t('widget.board.pauseVideo') : t('widget.board.playVideo')"
        @pointerdown.stop
        @click.stop="toggleVideoPlayback()"
      >
        <UIcon :name="videoPlaying ? 'i-lucide-pause' : 'i-lucide-play'" class="size-6" :class="videoPlaying ? '' : 'translate-x-0.5'" />
      </button>
      <!-- Bottom chrome: controls / loop / mute — same hover fade as play. -->
      <div
        v-if="!videoControlsOpen"
        data-board-tool
        class="absolute bottom-2 left-1/2 z-10 flex -translate-x-1/2 items-center gap-1 transition"
        :class="videoChromeVisible"
        @pointerdown.stop
      >
        <button
          type="button"
          class="flex h-7 items-center gap-1 rounded-full bg-black/60 px-2.5 text-white shadow-md backdrop-blur-sm transition hover:bg-black/75"
          :aria-label="t('widget.board.videoControls')"
          @click.stop="openVideoControls()"
        >
          <UIcon name="i-lucide-sliders-horizontal" class="size-3.5" />
          <span class="text-[11px] font-medium leading-none">{{ t('widget.board.videoControls') }}</span>
        </button>
        <button
          type="button"
          class="flex size-7 items-center justify-center rounded-full bg-black/60 text-white shadow-md backdrop-blur-sm transition hover:bg-black/75"
          :class="videoLoop ? 'border border-dashed border-neutral-400/80' : ''"
          :aria-label="videoLoop ? t('widget.board.videoLoopOff') : t('widget.board.videoLoopOn')"
          :aria-pressed="videoLoop"
          @click.stop="toggleVideoLoop()"
        >
          <UIcon name="i-lucide-repeat" class="size-3.5" />
        </button>
        <button
          type="button"
          class="flex size-7 items-center justify-center rounded-full bg-black/60 text-white shadow-md backdrop-blur-sm transition hover:bg-black/75"
          :aria-label="videoMuted ? t('widget.board.videoUnmute') : t('widget.board.videoMute')"
          :aria-pressed="videoMuted"
          @click.stop="toggleVideoMute()"
        >
          <UIcon :name="videoMuted ? 'i-lucide-volume-x' : 'i-lucide-volume-2'" class="size-3.5" />
        </button>
      </div>
</template>

<style scoped>
/* Kill the browser's native video drag ghost + blue selection flash. */
.board-media {
  -webkit-user-drag: none;
  user-select: none;
  -webkit-user-select: none;
}
</style>
