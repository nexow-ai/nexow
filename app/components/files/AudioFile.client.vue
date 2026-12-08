<script setup lang="ts">
// An audio file: the browser's own player to listen; for its owner, trim.
//
// Saving copies the encoded packets into a new file of the SAME format (mediabunny's
// Conversion), so a cut MP3 is still an MP3 and nothing is re-encoded. Edit mode plays
// from the bytes (a blob: URL), like VideoFile.
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import type { Input } from 'mediabunny'
import type { FileExport, FileFormatProps } from '~/files/editor'
import { clampTrim, formatTime, isTrimmed, playFrom, trimOption, type TrimRange } from '~/files/videoTrim'
import TrimTimeline from './video/TrimTimeline.vue'

const props = defineProps<FileFormatProps>()
const emit = defineEmits<{ dirty: [dirty: boolean]; error: [message: string] }>()
const { t } = useI18n({ useScope: 'global' })

const audio = ref<HTMLAudioElement | null>(null)
const phase = ref<'idle' | 'loading' | 'ready' | 'failed'>('idle')
const editUrl = ref<string | null>(null)
const fallbackUrl = ref<string | null>(null)
const duration = ref(0)
const convertible = ref(false)
const range = ref<TrimRange>({ start: 0, end: 0 })
const current = ref(0)
const progress = ref<number | null>(null)
let input: Input | null = null
let generation = 0

const src = computed(() => (props.editing && editUrl.value) || props.url || fallbackUrl.value || undefined)
const trimmed = computed(() => convertible.value && isTrimmed(range.value, duration.value))
watch(trimmed, (d) => emit('dirty', phase.value === 'ready' && d))

if (!props.url) {
  // A device-only file has no URL; play its bytes.
  props.loadBytes()
    .then((b) => { fallbackUrl.value = URL.createObjectURL(new Blob([b], { type: props.pointer.mime })) })
    .catch(() => emit('error', t('files.audio.loadFailed')))
}

async function prepare() {
  const mine = ++generation
  phase.value = 'loading'
  try {
    const blob = new Blob([await props.loadBytes()], { type: props.pointer.mime })
    if (mine !== generation) return
    editUrl.value = URL.createObjectURL(blob)
    const mb = await import('mediabunny')
    const inp = new mb.Input({ formats: mb.ALL_FORMATS, source: new mb.BlobSource(blob) })
    const [track, length] = await Promise.all([inp.getPrimaryAudioTrack(), inp.computeDuration()])
    if (mine !== generation) return inp.dispose()
    if (!track || !(length > 0)) throw new Error('no audio track')
    input = inp
    duration.value = length
    range.value = { start: 0, end: length }
    convertible.value = true
  } catch {
    if (mine !== generation) return
    convertible.value = false
    emit('error', t('files.audio.cannotTrim'))
  }
  phase.value = 'ready'
}

function reset() {
  ++generation
  input?.dispose()
  input = null
  const old = editUrl.value
  editUrl.value = null
  if (old) setTimeout(() => URL.revokeObjectURL(old), 1000)
  convertible.value = false
  progress.value = null
  range.value = { start: 0, end: duration.value }
  phase.value = 'idle'
  emit('dirty', false)
}

watch(() => props.editing, (on) => (on ? void prepare() : reset()), { immediate: true })
onBeforeUnmount(() => {
  reset()
  if (fallbackUrl.value) URL.revokeObjectURL(fallbackUrl.value)
})

// ─────────────── playback inside the clip ───────────────
function onTimeUpdate() {
  const a = audio.value
  if (!a) return
  current.value = a.currentTime
  if (props.editing && trimmed.value && !a.paused && a.currentTime >= range.value.end) {
    a.pause()
    a.currentTime = range.value.end
  }
}
function onPlay() {
  const a = audio.value
  if (!a || !props.editing || !trimmed.value) return
  const from = playFrom(a.currentTime, range.value)
  if (from !== a.currentTime) a.currentTime = from
}
function seek(time: number) {
  if (audio.value) audio.value.currentTime = time
  current.value = time
}
function setIn() {
  range.value = clampTrim({ ...range.value, start: audio.value?.currentTime ?? current.value }, duration.value, 'start')
}
function setOut() {
  range.value = clampTrim({ ...range.value, end: audio.value?.currentTime ?? current.value }, duration.value, 'end')
}

// ─────────────── save ───────────────
/** The container a cut is written in: the file's own, so its packets copy as they are. */
async function outputFormat() {
  const mb = await import('mediabunny')
  switch (props.pointer.ext) {
    case 'mp3': return new mb.Mp3OutputFormat()
    case 'wav': return new mb.WavOutputFormat()
    case 'ogg': return new mb.OggOutputFormat()
    case 'flac': return new mb.FlacOutputFormat()
    case 'aac': return new mb.AdtsOutputFormat()
    default: return new mb.Mp4OutputFormat({ fastStart: 'in-memory' }) // m4a
  }
}

async function exportFile(): Promise<FileExport | null> {
  if (phase.value !== 'ready' || !trimmed.value || !input) return null
  const mb = await import('mediabunny')
  const target = new mb.BufferTarget()
  const conversion = await mb.Conversion.init({
    input,
    output: new mb.Output({ format: await outputFormat(), target }),
    tracks: 'primary',
    trim: trimOption(range.value, duration.value),
    showWarnings: false
  })
  // Never save a file that silently lost its sound.
  if (!conversion.isValid || !conversion.utilizedTracks.some((tr) => tr.type === 'audio')) {
    void conversion.cancel().catch(() => {})
    throw new Error(t('files.audio.convertFailed'))
  }
  progress.value = 0
  conversion.onProgress = (p) => { progress.value = p }
  try {
    await conversion.execute()
  } catch {
    throw new Error(t('files.audio.convertFailed'))
  } finally {
    progress.value = null
  }
  if (!target.buffer) throw new Error(t('files.audio.convertFailed'))
  return { blob: new Blob([target.buffer], { type: props.pointer.mime }) }
}

defineExpose({ exportFile })
</script>

<template>
  <div class="flex h-full w-full flex-col">
    <div class="flex min-h-0 flex-1 items-center justify-center p-4">
      <div class="flex w-full max-w-md flex-col gap-3">
        <p class="truncate text-sm font-medium">{{ pointer.name }}</p>
        <audio
          ref="audio"
          :src="src"
          controls
          preload="metadata"
          class="w-full"
          @timeupdate="onTimeUpdate"
          @seeked="onTimeUpdate"
          @play="onPlay"
          @error="emit('error', t('files.audio.loadFailed'))"
        />
        <div v-if="progress !== null" class="text-xs">
          <p class="mb-1 text-muted">{{ t('files.audio.converting', { percent: Math.round(progress * 100) }) }}</p>
          <div class="h-1 overflow-hidden rounded-full bg-elevated">
            <div class="h-full bg-primary transition-[width]" :style="{ width: `${progress * 100}%` }" />
          </div>
        </div>
      </div>
    </div>

    <div v-if="editing" class="flex shrink-0 flex-col gap-2 border-t border-default bg-default px-2 py-2 text-xs">
      <div v-if="phase === 'loading'" class="flex items-center gap-2 text-muted">
        <UIcon name="i-lucide-loader-circle" class="size-4 animate-spin" />
        {{ t('files.video.preparing') }}
      </div>
      <template v-else-if="phase === 'ready' && convertible">
        <TrimTimeline v-model:range="range" :duration="duration" :current="current" :cut="null" @seek="seek" />
        <div class="flex flex-wrap items-center gap-x-3 gap-y-1 tabular-nums text-muted">
          <span>{{ t('files.video.in') }} <b class="font-medium text-default">{{ formatTime(range.start, true) }}</b></span>
          <span>{{ t('files.video.out') }} <b class="font-medium text-default">{{ formatTime(range.end, true) }}</b></span>
          <span>{{ t('files.video.length') }} <b class="font-medium text-default">{{ formatTime(range.end - range.start, true) }}</b></span>
          <span class="ms-auto">{{ t('files.video.playhead') }} <b class="font-medium text-default">{{ formatTime(current, true) }}</b></span>
        </div>
        <div class="flex flex-wrap items-center gap-1">
          <UButton size="xs" color="neutral" variant="outline" icon="i-lucide-arrow-right-to-line" :label="compact ? undefined : t('files.video.setIn')" :aria-label="t('files.video.setIn')" @click="setIn" />
          <UButton size="xs" color="neutral" variant="outline" icon="i-lucide-arrow-left-to-line" :label="compact ? undefined : t('files.video.setOut')" :aria-label="t('files.video.setOut')" @click="setOut" />
          <UButton v-if="trimmed" size="xs" color="neutral" variant="ghost" icon="i-lucide-undo-2" :label="compact ? undefined : t('files.video.resetTrim')" :aria-label="t('files.video.resetTrim')" @click="range = { start: 0, end: duration }" />
        </div>
      </template>
    </div>
  </div>
</template>
