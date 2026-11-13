<script setup lang="ts">
// A video file: the browser's own player to watch; for its owner, trim, mute and a poster
// frame.
//
// Saving copies the encoded packets into a new file (mediabunny's Conversion) and only
// re-encodes what can't be copied, so a trim is fast and loses nothing. A poster alone
// stores the original bytes again — the video itself is never touched for it. Edit mode
// plays from the bytes (a blob: URL), not the signed URL: a frame drawn from a
// cross-origin video would taint the poster canvas.
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import type { EncodedPacketSink, Input } from 'mediabunny'
import type { FileExport, FileFormatProps } from '~/files/editor'
import {
  clampTrim, cutStart, formatTime, isSnapped, isTrimmed, planVideoExport, playFrom, posterSize, trimOption,
  videoOutput, type TrimRange
} from '~/files/videoTrim'
import TrimTimeline from './video/TrimTimeline.vue'

const props = defineProps<FileFormatProps>()
const emit = defineEmits<{ dirty: [dirty: boolean]; error: [message: string] }>()
const { t } = useI18n({ useScope: 'global' })

const video = ref<HTMLVideoElement | null>(null)
// Copying packets needs no codecs; anything that must be re-encoded needs WebCodecs.
const webCodecs = typeof VideoEncoder === 'function' && typeof VideoDecoder === 'function'
const output = videoOutput(props.pointer.ext)

const phase = ref<'idle' | 'loading' | 'ready' | 'failed'>('idle')
const editUrl = ref<string | null>(null)
const fallbackUrl = ref<string | null>(null)
const duration = ref(0)
const hasAudio = ref(false)
/** mediabunny could read the file: trim and mute are possible. */
const convertible = ref(false)
const range = ref<TrimRange>({ start: 0, end: 0 })
const current = ref(0)
const muted = ref(false)
const poster = shallowRef<Blob | null>(null)
const posterUrl = ref<string | null>(null)
const keyframe = ref<number | null>(null)
const progress = ref<number | null>(null)
let input: Input | null = null
let packets: EncodedPacketSink | null = null
let generation = 0
let keyTimer: ReturnType<typeof setTimeout> | undefined

const src = computed(() => (props.editing && editUrl.value) || props.url || fallbackUrl.value || undefined)
const trimmed = computed(() => convertible.value && isTrimmed(range.value, duration.value))
const cut = computed(() => cutStart(range.value.start, keyframe.value, output.container))
const snapped = computed(() => trimmed.value && isSnapped(range.value.start, cut.value))
const dirty = computed(() => phase.value === 'ready' && (trimmed.value || muted.value || !!poster.value))
watch(dirty, (d) => emit('dirty', d))

if (!props.url) {
  // A device-only file has no URL; play its bytes.
  props.loadBytes()
    .then((b) => { fallbackUrl.value = URL.createObjectURL(new Blob([b], { type: props.pointer.mime })) })
    .catch(() => emit('error', t('files.video.loadFailed')))
}

function setPoster(blob: Blob | null) {
  if (posterUrl.value) URL.revokeObjectURL(posterUrl.value)
  poster.value = blob
  posterUrl.value = blob ? URL.createObjectURL(blob) : null
}

async function prepare() {
  const mine = ++generation
  phase.value = 'loading'
  let blob: Blob
  try {
    blob = new Blob([await props.loadBytes()], { type: props.pointer.mime })
    if (mine !== generation) return
    editUrl.value = URL.createObjectURL(blob)
  } catch {
    if (mine === generation) {
      phase.value = 'failed'
      emit('error', t('files.video.openFailed'))
    }
    return
  }
  try {
    const mb = await import('mediabunny')
    const inp = new mb.Input({ formats: mb.ALL_FORMATS, source: new mb.BlobSource(blob) })
    const [track, audio, length] = await Promise.all([inp.getPrimaryVideoTrack(), inp.getPrimaryAudioTrack(), inp.computeDuration()])
    if (mine !== generation) return inp.dispose()
    if (!track || !(length > 0)) throw new Error('no video track')
    input = inp
    packets = new mb.EncodedPacketSink(track)
    duration.value = length
    hasAudio.value = !!audio
    range.value = { start: 0, end: length }
    convertible.value = true
  } catch {
    // Unreadable here (an .ogv's Theora, say): the poster still works, cutting doesn't.
    if (mine !== generation) return
    convertible.value = false
    emit('error', t('files.video.cannotTrim'))
  }
  phase.value = 'ready'
}

function reset() {
  ++generation
  clearTimeout(keyTimer)
  input?.dispose()
  input = null
  packets = null
  // Revoked once the player has switched back to the stored URL, or it reports an error.
  const old = editUrl.value
  editUrl.value = null
  if (old) setTimeout(() => URL.revokeObjectURL(old), 1000)
  setPoster(null)
  convertible.value = false
  muted.value = false
  keyframe.value = null
  progress.value = null
  range.value = { start: 0, end: duration.value }
  phase.value = 'idle'
  if (video.value) video.value.muted = false
  emit('dirty', false)
}

watch(() => props.editing, (on) => (on ? void prepare() : reset()), { immediate: true })
onBeforeUnmount(() => {
  reset()
  if (fallbackUrl.value) URL.revokeObjectURL(fallbackUrl.value)
})

/** The keyframe a WebM copy starts from (see cutStart); null for MP4 or the very start. */
async function keyframeAt(start: number): Promise<number | null> {
  if (output.container !== 'webm' || !packets || start <= 0) return null
  const packet = await packets.getKeyPacket(start, { verifyKeyPackets: true }).catch(() => null)
  return packet?.timestamp ?? null
}
watch(() => range.value.start, (start) => {
  clearTimeout(keyTimer)
  if (output.container !== 'webm') return
  keyTimer = setTimeout(async () => {
    const k = await keyframeAt(start)
    if (range.value.start === start) keyframe.value = k
  }, 150)
})

// ─────────────── playback inside the clip ───────────────
function onTimeUpdate() {
  const v = video.value
  if (!v) return
  current.value = v.currentTime
  if (props.editing && trimmed.value && !v.paused && v.currentTime >= range.value.end) {
    v.pause()
    v.currentTime = range.value.end
  }
}
function onPlay() {
  const v = video.value
  if (!v || !props.editing || !trimmed.value) return
  const from = playFrom(v.currentTime, range.value)
  if (from !== v.currentTime) v.currentTime = from
}
function seek(time: number) {
  if (video.value) video.value.currentTime = time
  current.value = time
}

// The element's own time: `current` only ticks a few times a second while playing.
function setIn() {
  range.value = clampTrim({ ...range.value, start: video.value?.currentTime ?? current.value }, duration.value, 'start')
}
function setOut() {
  range.value = clampTrim({ ...range.value, end: video.value?.currentTime ?? current.value }, duration.value, 'end')
}
function toggleMute() {
  muted.value = !muted.value
  if (video.value) video.value.muted = muted.value
}

async function capturePoster() {
  const v = video.value
  if (!v?.videoWidth || v.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) {
    emit('error', t('files.video.posterFailed'))
    return
  }
  const size = posterSize(v.videoWidth, v.videoHeight)
  const canvas = document.createElement('canvas')
  canvas.width = size.w
  canvas.height = size.h
  try {
    canvas.getContext('2d')!.drawImage(v, 0, 0, size.w, size.h)
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85))
    if (!blob) throw new Error('no blob')
    setPoster(blob)
  } catch {
    emit('error', t('files.video.posterFailed'))
  }
}

// ─────────────── save ───────────────
async function convert(): Promise<Blob> {
  const mb = await import('mediabunny')
  if (!input) throw new Error(t('files.video.cannotTrim'))
  const webm = output.container === 'webm'
  const format = webm ? new mb.WebMOutputFormat() : new mb.Mp4OutputFormat({ fastStart: 'in-memory' })
  const target = new mb.BufferTarget()
  // Looked up again rather than trusting the debounced readout: Save may beat it.
  const start = cutStart(range.value.start, await keyframeAt(range.value.start), output.container)
  const conversion = await mb.Conversion.init({
    input,
    output: new mb.Output({ format, target }),
    tracks: 'primary',
    trim: trimOption({ start, end: range.value.end }, duration.value),
    audio: muted.value ? { discard: true } : undefined,
    copy: {
      // Copy whatever can be copied; without WebCodecs, ONLY copy (re-encoding would throw).
      ...(webCodecs ? {} : { mode: 'forced' as const }),
      shiftTolerance: Infinity,
      // A WebM cut already sits on a keyframe. 'shrink' starts the audio there too; the
      // default 'expand' would add ~0.4 s of Opus pre-roll ahead of the first frame.
      // MP4 keeps 'expand': its edit list hides whatever comes before the cut.
      boundaryPolicy: webm ? 'shrink' : 'expand'
    },
    showWarnings: false
  })
  // Never save a video that silently lost its picture or its sound.
  const lost = conversion.discardedTracks.find((d) => d.reason !== 'discarded_by_user')
  if (lost || !conversion.isValid || !conversion.utilizedTracks.some((tr) => tr.type === 'video')) {
    void conversion.cancel().catch(() => {})
    if (!webCodecs) throw new Error(t('files.video.needsWebCodecs'))
    if (!lost) throw new Error(t('files.video.convertFailed'))
    const codec = (await lost.track.getCodec().catch(() => null)) ?? '?'
    throw new Error(t('files.video.codecUnsupported', {
      track: t(lost.track.type === 'audio' ? 'files.video.trackAudio' : 'files.video.trackVideo'),
      codec,
      format: output.container.toUpperCase()
    }))
  }
  progress.value = 0
  conversion.onProgress = (p) => { progress.value = p }
  try {
    await conversion.execute()
  } catch {
    throw new Error(t('files.video.convertFailed'))
  } finally {
    progress.value = null
  }
  if (!target.buffer) throw new Error(t('files.video.convertFailed'))
  return new Blob([target.buffer], { type: format.mimeType })
}

async function exportFile(): Promise<FileExport | null> {
  if (phase.value !== 'ready') return null
  const plan = planVideoExport({ trimmed: trimmed.value, muted: muted.value, poster: !!poster.value })
  if (plan === 'none') return null
  const extra = poster.value ? { poster: poster.value } : {}
  if (plan === 'poster-only') return { blob: new Blob([await props.loadBytes()], { type: props.pointer.mime }), ...extra }
  return { blob: await convert(), ext: output.ext, ...extra }
}

defineExpose({ exportFile })
</script>

<template>
  <div class="flex h-full w-full flex-col">
    <div class="relative min-h-0 flex-1 bg-black">
      <video
        ref="video"
        :src="src"
        controls
        playsinline
        preload="metadata"
        class="h-full w-full object-contain"
        @timeupdate="onTimeUpdate"
        @seeked="onTimeUpdate"
        @play="onPlay"
        @error="emit('error', t('files.video.loadFailed'))"
      />
      <div v-if="progress !== null" class="absolute inset-x-0 bottom-0 bg-default/90 px-3 py-2 text-xs backdrop-blur">
        <p class="mb-1 text-muted">{{ t('files.video.converting', { percent: Math.round(progress * 100) }) }}</p>
        <div class="h-1 overflow-hidden rounded-full bg-elevated">
          <div class="h-full bg-primary transition-[width]" :style="{ width: `${progress * 100}%` }" />
        </div>
      </div>
    </div>

    <div v-if="editing" class="flex shrink-0 flex-col gap-2 border-t border-default bg-default px-2 py-2 text-xs">
      <div v-if="phase === 'loading'" class="flex items-center gap-2 text-muted">
        <UIcon name="i-lucide-loader-circle" class="size-4 animate-spin" />
        {{ t('files.video.preparing') }}
      </div>
      <template v-else-if="phase === 'ready'">
        <p v-if="!webCodecs" class="flex items-start gap-1.5 rounded-md bg-warning/10 px-2 py-1 text-warning">
          <UIcon name="i-lucide-triangle-alert" class="mt-px size-3.5 shrink-0" />
          {{ t('files.video.noWebCodecs') }}
        </p>
        <TrimTimeline
          v-if="convertible"
          v-model:range="range"
          :duration="duration"
          :current="current"
          :cut="snapped ? cut : null"
          @seek="seek"
        />
        <div v-if="convertible" class="flex flex-wrap items-center gap-x-3 gap-y-1 tabular-nums text-muted">
          <span>{{ t('files.video.in') }} <b class="font-medium text-default">{{ formatTime(range.start, true) }}</b></span>
          <span>{{ t('files.video.out') }} <b class="font-medium text-default">{{ formatTime(range.end, true) }}</b></span>
          <span>{{ t('files.video.length') }} <b class="font-medium text-default">{{ formatTime(range.end - cut, true) }}</b></span>
          <span class="ms-auto">{{ t('files.video.playhead') }} <b class="font-medium text-default">{{ formatTime(current, true) }}</b></span>
        </div>
        <div class="flex flex-wrap items-center gap-1">
          <template v-if="convertible">
            <UTooltip :text="t('files.video.setIn')">
              <UButton size="xs" color="neutral" variant="outline" icon="i-lucide-arrow-right-to-line" :label="compact ? undefined : t('files.video.setIn')" :aria-label="t('files.video.setIn')" @click="setIn" />
            </UTooltip>
            <UTooltip :text="t('files.video.setOut')">
              <UButton size="xs" color="neutral" variant="outline" icon="i-lucide-arrow-left-to-line" :label="compact ? undefined : t('files.video.setOut')" :aria-label="t('files.video.setOut')" @click="setOut" />
            </UTooltip>
            <UButton v-if="trimmed" size="xs" color="neutral" variant="ghost" icon="i-lucide-undo-2" :label="compact ? undefined : t('files.video.resetTrim')" :aria-label="t('files.video.resetTrim')" @click="range = { start: 0, end: duration }" />
          </template>
          <UTooltip v-if="convertible" :text="hasAudio ? (muted ? t('files.video.unmute') : t('files.video.mute')) : t('files.video.noAudio')">
            <UButton
              size="xs"
              :color="muted ? 'primary' : 'neutral'"
              :variant="muted ? 'soft' : 'outline'"
              :icon="muted ? 'i-lucide-volume-x' : 'i-lucide-volume-2'"
              :label="compact ? undefined : (muted ? t('files.video.muted') : t('files.video.mute'))"
              :aria-label="t('files.video.mute')"
              :aria-pressed="muted"
              :disabled="!hasAudio"
              @click="toggleMute"
            />
          </UTooltip>
          <div class="ms-auto flex items-center gap-1">
            <div v-if="posterUrl" class="relative">
              <img :src="posterUrl" :alt="t('files.video.posterSet')" class="h-7 rounded border border-default object-cover">
              <button type="button" class="absolute -right-1.5 -top-1.5 grid size-4 place-items-center rounded-full bg-inverted text-inverted" :aria-label="t('files.video.posterClear')" @click="setPoster(null)">
                <UIcon name="i-lucide-x" class="size-3" />
              </button>
            </div>
            <UButton size="xs" color="neutral" variant="outline" icon="i-lucide-image-plus" :label="compact ? undefined : t('files.video.poster')" :aria-label="t('files.video.poster')" @click="capturePoster" />
          </div>
        </div>
        <p v-if="snapped" class="text-dimmed">{{ t('files.video.snapNote', { time: formatTime(cut, true) }) }}</p>
        <p v-if="output.ext && (trimmed || muted)" class="text-dimmed">{{ t('files.video.savesAsMp4') }}</p>
      </template>
    </div>
  </div>
</template>
