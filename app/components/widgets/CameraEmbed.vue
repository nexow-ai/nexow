<script setup lang="ts">
// The device camera a widget asked for (ctx.embed.camera).
//
// Photos and camera-videos are drawn through a canvas so the selected filter is
// in the file, not only on the preview. They go to a device-local roll — the
// gallery button — and nowhere else.
//
// Record also offers the current screen and the whole app window. Those takes
// are the screen recorder: the browser's sharing picker, then its review. A
// copy lands in the same roll when it fits, so the gallery is one place for
// everything this widget captured.

import { computed, effectScope, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import {
  CAMERA_FILTERS,
  cameraFilterCss,
  isCameraFilterId,
  type CameraFilterId
} from '~/capture/cameraFilters'
import {
  CAMERA_CLIP_MAX_MS,
  CAMERA_ROLL_ITEM_MAX_BYTES,
  type CameraRollSource
} from '~/capture/cameraRoll'
import {
  bindScreenClipFiler,
  cancelScreenClipIfStillIdle,
  hasPendingScreenClip,
  rememberScreenClip
} from '~/capture/cameraScreenClip'
import { extensionForMime, pickRecorderMime } from '~/capture/recorderCodecs'
import { requestScreenRecordingStop, screenRecorderPhase, screenRecorderResult } from '~/composables/ui-chrome/useScreenRecorder'
import { notify } from '~/utils/notify'

const props = defineProps<{
  title: string
  facingMode?: 'user' | 'environment'
}>()

const { t } = useI18n({ useScope: 'global' })
const { items, savesToAccount, add: addRollItem, remove: removeRollItem } = useCameraRoll()

const cameraVideoEl = ref<HTMLVideoElement | null>(null)
const cameraStream = shallowRef<MediaStream | null>(null)
const cameraLoading = ref(false)
const cameraError = ref('')
const facing = ref<'user' | 'environment'>(props.facingMode === 'environment' ? 'environment' : 'user')
const filterId = usePersistedStringState<CameraFilterId>(
  'nexow-camera-filter',
  'none',
  isCameraFilterId
)
const filtersOpen = ref(false)
const recordAsk = ref(false)
const galleryOpen = ref(false)
const viewingId = ref<string | null>(null)
const flash = ref(false)
const recordingCamera = ref(false)
const elapsedLabel = ref('0:00')

const screenPhase = screenRecorderPhase()

const cameraRunning = computed(() => !!cameraStream.value)
const cameraSupported = computed(() =>
  typeof navigator !== 'undefined' &&
  !!navigator.mediaDevices &&
  typeof navigator.mediaDevices.getUserMedia === 'function'
)
const previewFilter = computed(() => cameraFilterCss(filterId.value))
const screenLive = computed(() => {
  const phase = screenPhase.value
  return phase === 'starting' || phase === 'recording' || phase === 'paused' || phase === 'finalizing'
})
const viewing = computed(() => items.value.find((item) => item.id === viewingId.value) ?? null)
const latestThumb = computed(() => {
  const item = items.value[0]
  if (!item) return ''
  return item.posterUrl || (item.kind === 'photo' ? item.url : '')
})

let mediaRecorder: MediaRecorder | null = null
let recordChunks: Blob[] = []
let recordBytes = 0
let recordStartedAt = 0
let recordTimer: ReturnType<typeof setInterval> | null = null
let recordRaf = 0
let recordCanvas: HTMLCanvasElement | null = null
let recordStream: MediaStream | null = null
let recordMime = ''
let stoppedForLimit = false
let clipFinished = false
let clipStopStarted = false
let clipToken = 0
let clipStopTimer: ReturnType<typeof setTimeout> | null = null
let drawing = false
let flashTimer: ReturnType<typeof setTimeout> | null = null

function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000))
  const minutes = Math.floor(total / 60)
  const seconds = total % 60
  return `${minutes}:${String(seconds).padStart(2, '0')}`
}

function cameraErrorMessage(err: unknown): string {
  const name = err instanceof DOMException ? err.name : ''
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') return t('widget.camera.denied')
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') return t('widget.camera.unavailable')
  if (name === 'NotReadableError' || name === 'TrackStartError') return t('widget.camera.inUse')
  if (err instanceof Error && err.message) return err.message
  return t('widget.camera.denied')
}

function stopCamera(): void {
  const stream = cameraStream.value
  // Drop the ref before stopping tracks. `ended` fires synchronously from
  // track.stop(), and that handler must not treat a deliberate stop as the
  // camera dying underneath a recording.
  cameraStream.value = null
  if (cameraVideoEl.value) cameraVideoEl.value.srcObject = null
  if (stream) {
    for (const track of stream.getTracks()) track.stop()
  }
}

async function startCamera(mode = facing.value): Promise<void> {
  cameraError.value = ''
  if (!cameraSupported.value) {
    cameraError.value = t('widget.camera.unavailable')
    return
  }
  cameraLoading.value = true
  try {
    stopCamera()
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: mode } }
    })
    facing.value = mode
    cameraStream.value = stream
    const videoTrack = (typeof stream.getVideoTracks === 'function' ? stream.getVideoTracks() : stream.getTracks())[0]
    videoTrack?.addEventListener?.('ended', () => {
      if (cameraStream.value !== stream) return
      // The device went away (screen switch, another app took it). Keep the
      // clip, then leave the preview so the next start is a fresh camera.
      if (recordingCamera.value || mediaRecorder) stopCameraRecording()
      stopCamera()
    })
    await nextTick()
    if (cameraVideoEl.value) {
      cameraVideoEl.value.srcObject = stream
      await cameraVideoEl.value.play().catch(() => {})
    }
  } catch (err) {
    cameraError.value = cameraErrorMessage(err)
    stopCamera()
  } finally {
    cameraLoading.value = false
  }
}

function haltRecordLoop(): void {
  drawing = false
  if (recordRaf) cancelAnimationFrame(recordRaf)
  recordRaf = 0
  if (recordTimer) clearInterval(recordTimer)
  recordTimer = null
  recordStream?.getTracks().forEach((track) => track.stop())
  recordStream = null
}

function finishCameraClip(blob: Blob, poster: Blob | null, width: number, height: number, durationMs: number): void {
  // stop() and the track ending can both ask to finish the same clip.
  if (clipFinished) return
  clipFinished = true
  recordingCamera.value = false
  elapsedLabel.value = '0:00'
  recordStartedAt = 0
  if (!blob.size) {
    cameraError.value = t('widget.camera.recordFailed')
    return
  }
  const hitLimit = stoppedForLimit
  stoppedForLimit = false
  void addRollItem({
    kind: 'video',
    source: 'camera',
    filterId: filterId.value,
    mime: blob.type || recordMime,
    blob,
    poster,
    width,
    height,
    durationMs
  }).then((outcome) => {
    if (outcome === 'saved') {
      notify({
        level: 'success',
        title: hitLimit ? t('widget.camera.clipLimit') : t('widget.camera.savedVideo'),
        source: 'capture',
        record: false
      })
      return
    }
    notify({
      level: 'warn',
      title: outcome === 'too-large' ? t('widget.camera.tooLargeForRoll') : t('widget.camera.saveFailed'),
      source: 'capture',
      record: false
    })
  })
}

function releaseRecordLoop(): void {
  if (clipStopTimer) clearTimeout(clipStopTimer)
  clipStopTimer = null
  haltRecordLoop()
}

function stopCameraRecording(): void {
  if (clipStopStarted) return
  const recorder = mediaRecorder
  const canvas = recordCanvas
  const width = canvas?.width ?? 0
  const height = canvas?.height ?? 0
  const mime = recordMime
  const durationMs = recordStartedAt ? Date.now() - recordStartedAt : 0
  recordStartedAt = 0
  // The button reads this flag. Clear it now: a recorder that never fires
  // `stop` (the screen was torn down under it) used to leave the control
  // showing "recording" with no way to start again.
  recordingCamera.value = false
  elapsedLabel.value = '0:00'

  const seal = (blob: Blob) => {
    if (clipFinished) return
    releaseRecordLoop()
    recordChunks = []
    recordBytes = 0
    if (!blob.size) {
      clipFinished = true
      return
    }
    if (!canvas) {
      finishCameraClip(blob, null, width, height, durationMs)
      return
    }
    canvas.toBlob((poster) => {
      finishCameraClip(blob, poster, width, height, durationMs)
    }, 'image/jpeg', 0.8)
  }

  const token = ++clipToken
  if (!recorder || recorder.state === 'inactive') {
    clipStopStarted = true
    mediaRecorder = null
    seal(new Blob(recordChunks, { type: mime }))
    return
  }

  clipStopStarted = true
  mediaRecorder = null
  // Leave the canvas stream running until the encoder has taken its last
  // frames. Stopping those tracks first makes Chrome drop `onstop`, and the
  // clip never reaches the gallery.
  let sealed = false
  const once = (blob: Blob) => {
    if (sealed || token !== clipToken) return
    sealed = true
    seal(blob)
  }
  recorder.onstop = () => {
    once(new Blob(recordChunks, { type: mime || recorder.mimeType }))
  }
  clipStopTimer = setTimeout(() => {
    try {
      if (recorder.state !== 'inactive') recorder.stop()
    } catch {
      // Already stopped.
    }
    once(new Blob(recordChunks, { type: mime }))
  }, 1500)
  try { recorder.requestData() } catch { /* a flush is optional; stop() still finalizes */ }
  try {
    recorder.stop()
  } catch {
    once(new Blob(recordChunks, { type: mime }))
  }
}

function startCameraRecording(): void {
  recordAsk.value = false
  const video = cameraVideoEl.value
  if (!video || recordingCamera.value) return
  const mime = pickRecorderMime()
  if (!mime) {
    cameraError.value = t('widget.camera.noCodec')
    return
  }
  const width = video.videoWidth
  const height = video.videoHeight
  if (!width || !height) {
    cameraError.value = t('widget.camera.recordFailed')
    return
  }
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d', { alpha: false })
  if (!ctx || typeof canvas.captureStream !== 'function') {
    cameraError.value = t('widget.camera.recordFailed')
    return
  }
  let stream: MediaStream
  try {
    stream = canvas.captureStream(30)
  } catch {
    cameraError.value = t('widget.camera.recordFailed')
    return
  }
  const draw = () => {
    if (!drawing) return
    try {
      ctx.filter = cameraFilterCss(filterId.value)
      ctx.drawImage(video, 0, 0, width, height)
    } catch {
      // The track can end between frames. Drop the frame; the loop stops
      // when the recording does.
    }
    if (drawing) recordRaf = requestAnimationFrame(draw)
  }
  drawing = true
  recordChunks = []
  recordBytes = 0
  stoppedForLimit = false
  clipFinished = false
  clipStopStarted = false
  clipToken++
  if (clipStopTimer) clearTimeout(clipStopTimer)
  clipStopTimer = null
  try {
    mediaRecorder = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 1_600_000 })
  } catch {
    drawing = false
    stream.getTracks().forEach((track) => track.stop())
    cameraError.value = t('widget.camera.recordFailed')
    return
  }
  recordMime = mediaRecorder.mimeType || mime
  recordCanvas = canvas
  recordStream = stream
  mediaRecorder.ondataavailable = (event) => {
    if (!event.data?.size) return
    recordChunks.push(event.data)
    recordBytes += event.data.size
    if (recordBytes >= CAMERA_ROLL_ITEM_MAX_BYTES) {
      stoppedForLimit = true
      stopCameraRecording()
    }
  }
  mediaRecorder.onerror = () => {
    if (recordingCamera.value) stopCameraRecording()
  }
  draw()
  try {
    mediaRecorder.start(1000)
  } catch {
    haltRecordLoop()
    mediaRecorder = null
    cameraError.value = t('widget.camera.recordFailed')
    return
  }
  recordingCamera.value = true
  recordStartedAt = Date.now()
  elapsedLabel.value = '0:00'
  cameraError.value = ''
  recordTimer = setInterval(() => {
    const ms = Date.now() - recordStartedAt
    elapsedLabel.value = formatElapsed(ms)
    if (ms >= CAMERA_CLIP_MAX_MS) {
      stoppedForLimit = true
      stopCameraRecording()
    }
  }, 250)
}

async function takePhoto(): Promise<void> {
  const video = cameraVideoEl.value
  if (!video?.videoWidth || !video.videoHeight || recordingCamera.value) return
  const canvas = document.createElement('canvas')
  canvas.width = video.videoWidth
  canvas.height = video.videoHeight
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  ctx.filter = cameraFilterCss(filterId.value)
  ctx.drawImage(video, 0, 0, canvas.width, canvas.height)
  const blob = await new Promise<Blob | null>((resolve) => {
    canvas.toBlob(resolve, 'image/jpeg', 0.92)
  })
  if (!blob) {
    notify({ level: 'warn', title: t('widget.camera.saveFailed'), source: 'capture', record: false })
    return
  }
  flash.value = true
  if (flashTimer) clearTimeout(flashTimer)
  flashTimer = setTimeout(() => { flash.value = false }, 180)
  const outcome = await addRollItem({
    kind: 'photo',
    source: 'camera',
    filterId: filterId.value,
    mime: 'image/jpeg',
    blob,
    poster: null,
    width: canvas.width,
    height: canvas.height,
    durationMs: 0
  })
  notify({
    level: outcome === 'saved' ? 'success' : 'warn',
    title: outcome === 'saved'
      ? t('widget.camera.savedPhoto')
      : outcome === 'too-large'
        ? t('widget.camera.tooLargeForRoll')
        : t('widget.camera.saveFailed'),
    source: 'capture',
    record: false
  })
}

function openRecordAsk(): void {
  if (recordingCamera.value) {
    stopCameraRecording()
    return
  }
  // A screen take survives the widget being unmounted. The button has to be
  // able to end it — disabling it is what left "recording" stuck after a
  // screen switch, with no stop and no clip in the gallery.
  if (screenLive.value) {
    requestScreenRecordingStop()
    return
  }
  filtersOpen.value = false
  galleryOpen.value = false
  recordAsk.value = !recordAsk.value
}

function openFilters(): void {
  recordAsk.value = false
  filtersOpen.value = !filtersOpen.value
}

function openGallery(): void {
  recordAsk.value = false
  filtersOpen.value = false
  viewingId.value = null
  galleryOpen.value = !galleryOpen.value
}

function selectFilter(id: CameraFilterId): void {
  filterId.value = id
}

async function onSwitch(): Promise<void> {
  if (recordingCamera.value) stopCameraRecording()
  await startCamera(facing.value === 'user' ? 'environment' : 'user')
}

async function onStop(): Promise<void> {
  if (recordingCamera.value) stopCameraRecording()
  stopCamera()
}

function onScreenChosen(source: Extract<CameraRollSource, 'canvas' | 'window'>): void {
  rememberScreenClip({ source, filterId: filterId.value })
  recordAsk.value = false
  // start() either moves the recorder off `idle` before the next turn, or it
  // bailed. A pending flag left on idle would file the next toolbar recording
  // into this roll.
  void nextTick(() => {
    cancelScreenClipIfStillIdle(source, screenPhase.value)
  })
}

bindScreenClipFiler(async (clip) => {
  const recorded = screenRecorderResult().value
  if (!recorded || recorded.file.size > CAMERA_ROLL_ITEM_MAX_BYTES) {
    if (recorded) {
      notify({ level: 'info', title: t('widget.camera.tooLargeForRoll'), source: 'capture', record: false })
    }
    return
  }
  const outcome = await addRollItem({
    kind: 'video',
    source: clip.source,
    filterId: clip.filterId,
    mime: recorded.file.type || 'video/webm',
    blob: recorded.file,
    poster: null,
    width: 0,
    height: 0,
    durationMs: recorded.durationMs
  })
  if (outcome !== 'saved') {
    notify({
      level: 'warn',
      title: outcome === 'too-large' ? t('widget.camera.tooLargeForRoll') : t('widget.camera.saveFailed'),
      source: 'capture',
      record: false
    })
  }
})

function downloadItem(item: { url: string; kind: 'photo' | 'video'; mime: string; createdAt: number }): void {
  const anchor = document.createElement('a')
  anchor.href = item.url
  const ext = item.kind === 'photo' ? 'jpg' : extensionForMime(item.mime)
  anchor.download = `nexow-${item.kind}-${item.createdAt}.${ext}`
  anchor.click()
}

async function deleteViewing(): Promise<void> {
  const id = viewingId.value
  if (!id) return
  viewingId.value = null
  await removeRollItem(id)
}

function filterLabel(id: string): string {
  return t(`widget.camera.filter.${isCameraFilterId(id) ? id : 'none'}`)
}

function onKey(event: KeyboardEvent): void {
  if (event.key !== 'Escape') return
  if (viewingId.value) {
    viewingId.value = null
    event.stopPropagation()
  } else if (galleryOpen.value) {
    galleryOpen.value = false
    event.stopPropagation()
  } else if (recordAsk.value) {
    recordAsk.value = false
    event.stopPropagation()
  } else if (filtersOpen.value) {
    filtersOpen.value = false
    event.stopPropagation()
  }
}

watch(() => props.facingMode, (mode) => {
  if (!mode || cameraStream.value) return
  facing.value = mode
})

onMounted(() => {
  window.addEventListener('keydown', onKey)
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKey)
  if (flashTimer) clearTimeout(flashTimer)
  if (recordingCamera.value) stopCameraRecording()
  // This screen is going away. A screen take started here would otherwise
  // keep the record button stuck on "recording" when the widget comes back,
  // and the clip would never be filed.
  if (hasPendingScreenClip()) requestScreenRecordingStop()
  stopCamera()
})
</script>

<template>
  <div class="relative flex h-full w-full items-center justify-center overflow-hidden bg-black text-white">
    <video
      v-show="cameraRunning"
      ref="cameraVideoEl"
      class="pointer-events-none h-full w-full object-cover"
      :style="{ filter: previewFilter }"
      autoplay
      playsinline
      muted
    />

    <div v-if="flash" class="camera-flash" />

    <div v-if="!cameraRunning" class="flex max-w-[20rem] flex-col items-center gap-3 px-5 text-center">
      <span class="flex size-10 items-center justify-center rounded-lg border border-neutral-400/25 bg-neutral-400/10 text-white">
        <UIcon name="i-lucide-camera" class="size-5" />
      </span>
      <div class="space-y-1">
        <p class="text-sm font-semibold">{{ title }}</p>
        <p class="text-xs leading-5 text-white/60">{{ savesToAccount ? t('widget.camera.account') : t('widget.camera.local') }}</p>
      </div>
      <button
        type="button"
        class="inline-flex min-h-8 items-center gap-1.5 rounded-lg border border-primary/40 bg-primary/15 px-3 text-xs font-semibold text-primary disabled:cursor-not-allowed disabled:opacity-60"
        :disabled="cameraLoading"
        :aria-label="t('widget.camera.start')"
        @click="startCamera()"
      >
        <UIcon name="i-lucide-video" class="size-3.5 shrink-0" />
        <span>{{ cameraLoading ? t('widget.camera.starting') : t('widget.camera.start') }}</span>
      </button>
      <button
        type="button"
        class="inline-flex min-h-8 items-center gap-1.5 rounded-lg border border-white/15 bg-white/10 px-3 text-xs font-semibold text-white"
        :aria-label="t('widget.camera.gallery')"
        @click="openGallery"
      >
        <UIcon name="i-lucide-images" class="size-3.5 shrink-0" />
        <span>{{ t('widget.camera.gallery') }}</span>
        <span v-if="items.length" class="tabular-nums text-white/70">{{ items.length }}</span>
      </button>
      <p v-if="cameraError" class="text-xs leading-5 text-red-400">{{ cameraError }}</p>
    </div>

    <template v-else>
      <div
        v-if="recordingCamera || screenLive"
        class="absolute left-2 top-2 z-10 inline-flex items-center gap-1.5 rounded-full bg-black/60 px-2 py-1 text-[11px] font-semibold"
      >
        <span class="size-1.5 rounded-full bg-red-500" />
        <span>{{ recordingCamera ? elapsedLabel : t('widget.camera.recordingApp') }}</span>
      </div>

      <p
        v-if="cameraError"
        class="absolute inset-x-2 top-10 z-10 rounded-lg bg-black/70 px-2 py-1 text-center text-[11px] text-red-300"
      >
        {{ cameraError }}
      </p>

      <div class="absolute right-2 top-2 z-10 flex items-center gap-1" @pointerdown.stop>
        <button
          type="button"
          class="camera-bar-btn"
          :disabled="cameraLoading || recordingCamera"
          :aria-label="t('widget.camera.switch')"
          @click="onSwitch"
        >
          <UIcon name="i-lucide-refresh-cw" class="size-3.5 shrink-0" />
          <span>{{ t('widget.camera.switch') }}</span>
        </button>
        <button
          type="button"
          class="camera-bar-btn"
          :aria-label="t('widget.camera.stop')"
          @click="onStop"
        >
          <UIcon name="i-lucide-video-off" class="size-3.5 shrink-0" />
          <span>{{ t('widget.camera.stop') }}</span>
        </button>
      </div>

      <div class="absolute inset-x-0 bottom-0 z-10 flex flex-col items-center px-3 pb-3" @pointerdown.stop>
        <WidgetsCameraRecordChooser
          v-if="recordAsk"
          @close="recordAsk = false"
          @camera="startCameraRecording"
          @screen="onScreenChosen"
        />

        <div v-if="filtersOpen" class="camera-filter-row mb-2 flex w-full gap-2 overflow-x-auto pb-1">
          <button
            v-for="filter in CAMERA_FILTERS"
            :key="filter.id"
            type="button"
            class="camera-filter"
            :class="{ 'camera-filter--on': filterId === filter.id }"
            :aria-label="filterLabel(filter.id)"
            :aria-pressed="filterId === filter.id"
            @click="selectFilter(filter.id)"
          >
            <span class="camera-filter-swatch" :style="{ filter: filter.css }" />
            <span class="text-[10px] leading-none">{{ filterLabel(filter.id) }}</span>
          </button>
        </div>

        <div class="flex w-full items-center justify-between gap-2">
          <button
            type="button"
            class="camera-round-btn relative"
            :aria-label="t('widget.camera.gallery')"
            :aria-pressed="galleryOpen"
            @click="openGallery"
          >
            <img v-if="latestThumb" :src="latestThumb" alt="" class="size-7 rounded-md object-cover" />
            <UIcon v-else name="i-lucide-images" class="size-4" />
            <span
              v-if="items.length"
              class="absolute -right-1 -top-1 min-w-4 rounded-full bg-white px-1 text-center text-[9px] font-bold leading-4 text-black"
            >
              {{ items.length }}
            </span>
          </button>

          <div class="flex items-center gap-3">
            <button
              type="button"
              class="camera-shutter"
              :disabled="recordingCamera"
              :aria-label="t('widget.camera.photo')"
              @click="takePhoto"
            />
            <button
              type="button"
              class="camera-record"
              :class="{ 'camera-record--live': recordingCamera || screenLive }"
              :aria-label="(recordingCamera || screenLive) ? t('widget.camera.stopRecording') : t('widget.camera.record')"
              :aria-expanded="recordAsk"
              @click="openRecordAsk"
            >
              <span v-if="recordingCamera || screenLive" class="camera-record-stop" />
            </button>
          </div>

          <button
            type="button"
            class="camera-round-btn"
            :aria-label="filtersOpen ? t('widget.camera.hideFilters') : t('widget.camera.filtersButton')"
            :aria-pressed="filtersOpen"
            @click="openFilters"
          >
            <UIcon name="i-lucide-blend" class="size-4" />
          </button>
        </div>
      </div>
    </template>

    <div
      v-if="galleryOpen"
      class="absolute inset-0 z-20 flex flex-col bg-black/95"
      role="dialog"
      :aria-label="t('widget.camera.gallery')"
      @pointerdown.stop
    >
      <div class="flex items-center justify-between gap-2 px-3 py-2">
        <p class="text-sm font-semibold">{{ t('widget.camera.gallery') }}</p>
        <button
          type="button"
          class="camera-bar-btn"
          :aria-label="t('widget.camera.close')"
          @click="galleryOpen = false"
        >
          <UIcon name="i-lucide-x" class="size-3.5" />
        </button>
      </div>

      <div v-if="viewing" class="flex min-h-0 flex-1 flex-col">
        <div class="flex min-h-0 flex-1 items-center justify-center px-3">
          <video
            v-if="viewing.kind === 'video'"
            :src="viewing.url"
            class="max-h-full max-w-full"
            controls
            autoplay
            playsinline
          />
          <img
            v-else
            :src="viewing.url"
            alt=""
            class="max-h-full max-w-full object-contain"
          />
        </div>
        <div class="flex items-center justify-between gap-2 px-3 py-2">
          <button type="button" class="camera-bar-btn" @click="viewingId = null">
            <UIcon name="i-lucide-arrow-left" class="size-3.5" />
            <span>{{ t('widget.camera.gallery') }}</span>
          </button>
          <div class="flex items-center gap-1">
            <button
              type="button"
              class="camera-bar-btn"
              :aria-label="t('widget.camera.download')"
              @click="downloadItem(viewing)"
            >
              <UIcon name="i-lucide-download" class="size-3.5" />
              <span>{{ t('widget.camera.download') }}</span>
            </button>
            <button
              type="button"
              class="camera-bar-btn"
              :aria-label="t('widget.camera.delete')"
              @click="deleteViewing"
            >
              <UIcon name="i-lucide-trash-2" class="size-3.5" />
              <span>{{ t('widget.camera.delete') }}</span>
            </button>
          </div>
        </div>
      </div>

      <div v-else-if="!items.length" class="flex flex-1 flex-col items-center justify-center gap-1 px-6 text-center">
        <UIcon name="i-lucide-images" class="mb-1 size-6 text-white/50" />
        <p class="text-sm font-semibold">{{ t('widget.camera.empty') }}</p>
        <p class="text-xs leading-5 text-white/55">{{ t('widget.camera.emptyHint') }}</p>
      </div>

      <div v-else class="grid min-h-0 flex-1 grid-cols-3 content-start gap-1 overflow-y-auto p-2">
        <button
          v-for="item in items"
          :key="item.id"
          type="button"
          class="relative aspect-square overflow-hidden rounded-md bg-white/5"
          :aria-label="item.kind === 'photo' ? t('widget.camera.photo') : t('widget.camera.record')"
          @click="viewingId = item.id"
        >
          <img
            v-if="item.kind === 'photo'"
            :src="item.url"
            alt=""
            class="h-full w-full object-cover"
          />
          <video
            v-else-if="!item.posterUrl"
            :src="item.url"
            class="h-full w-full object-cover"
            muted
            playsinline
            preload="metadata"
          />
          <img
            v-else
            :src="item.posterUrl"
            alt=""
            class="h-full w-full object-cover"
          />
          <span class="absolute bottom-1 left-1 rounded bg-black/70 px-1 text-[9px] font-semibold uppercase">
            {{ item.kind === 'photo' ? t('widget.camera.photoShort') : t('widget.camera.videoShort') }}
          </span>
          <span
            v-if="item.durationMs > 0"
            class="absolute bottom-1 right-1 rounded bg-black/70 px-1 text-[9px] font-semibold tabular-nums"
          >
            {{ formatElapsed(item.durationMs) }}
          </span>
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.camera-flash {
  position: absolute;
  inset: 0;
  z-index: 5;
  background: white;
  pointer-events: none;
  animation: camera-flash 180ms ease-out forwards;
}

@keyframes camera-flash {
  from { opacity: 0.9; }
  to { opacity: 0; }
}

.camera-bar-btn {
  display: inline-flex;
  min-height: 1.75rem;
  align-items: center;
  justify-content: center;
  gap: 0.35rem;
  border: 1px solid rgb(255 255 255 / 0.16);
  border-radius: 0.5rem;
  background: rgb(0 0 0 / 0.5);
  color: white;
  padding: 0 0.55rem;
  font-size: 0.6875rem;
  font-weight: 650;
  cursor: pointer;
  backdrop-filter: blur(14px);
}

.camera-bar-btn:hover:not(:disabled) {
  background: rgb(255 255 255 / 0.14);
}

.camera-bar-btn:disabled {
  cursor: not-allowed;
  opacity: 0.5;
}

.camera-round-btn {
  display: inline-flex;
  width: 2.5rem;
  height: 2.5rem;
  align-items: center;
  justify-content: center;
  border: 1px solid rgb(255 255 255 / 0.16);
  border-radius: 9999px;
  background: rgb(0 0 0 / 0.5);
  color: white;
  cursor: pointer;
  backdrop-filter: blur(14px);
}

.camera-round-btn:hover {
  background: rgb(255 255 255 / 0.14);
}

.camera-shutter {
  width: 3.15rem;
  height: 3.15rem;
  border: 3px solid white;
  border-radius: 9999px;
  background:
    radial-gradient(circle, white 0 62%, transparent 64%);
  box-shadow: 0 0 0 4px rgb(0 0 0 / 0.35);
  cursor: pointer;
}

.camera-shutter:disabled {
  cursor: not-allowed;
  opacity: 0.4;
}

.camera-record {
  display: inline-flex;
  width: 2.6rem;
  height: 2.6rem;
  align-items: center;
  justify-content: center;
  border: 2px solid white;
  border-radius: 9999px;
  background: transparent;
  cursor: pointer;
}

.camera-record::before {
  content: '';
  width: 1.15rem;
  height: 1.15rem;
  border-radius: 9999px;
  background: #ef4444;
}

.camera-record--live::before {
  display: none;
}

.camera-record-stop {
  width: 0.85rem;
  height: 0.85rem;
  border-radius: 0.15rem;
  background: #ef4444;
}

.camera-record:disabled {
  cursor: not-allowed;
  opacity: 0.4;
}

.camera-filter-row {
  scrollbar-width: none;
}

.camera-filter-row::-webkit-scrollbar {
  display: none;
}

.camera-filter {
  display: flex;
  width: 3.4rem;
  flex: none;
  flex-direction: column;
  align-items: center;
  gap: 0.25rem;
  border: 0;
  background: transparent;
  color: white;
  cursor: pointer;
  opacity: 0.8;
}

.camera-filter--on {
  opacity: 1;
}

.camera-filter-swatch {
  width: 2.15rem;
  height: 2.15rem;
  border-radius: 9999px;
  background: conic-gradient(from 20deg, #f97316, #eab308, #22c55e, #38bdf8, #a78bfa, #f97316);
  box-shadow: 0 0 0 1px rgb(255 255 255 / 0.2);
}

.camera-filter--on .camera-filter-swatch {
  box-shadow: 0 0 0 2px white;
}
</style>
