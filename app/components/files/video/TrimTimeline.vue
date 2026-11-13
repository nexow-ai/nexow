<script setup lang="ts">
// The trim scrubber: the whole video as a bar, the kept clip highlighted between an in and
// an out handle, and the playhead. Drag a handle to trim (the video follows it), drag or
// tap the bar to scrub. Handles are sliders for the keyboard: arrows nudge 0.1 s, with
// Shift 1 s. A handle's captured pointer events bubble to the bar, which handles them.
import { computed, ref } from 'vue'
import { clampTrim, formatTime, type TrimRange } from '~/files/videoTrim'

const props = defineProps<{
  duration: number
  current: number
  /** Where the cut really starts when it had to snap to a keyframe, else null. */
  cut: number | null
}>()
const range = defineModel<TrimRange>('range', { required: true })
const emit = defineEmits<{ seek: [time: number] }>()

const { t } = useI18n({ useScope: 'global' })

const bar = ref<HTMLElement | null>(null)
const dragging = ref<'start' | 'end' | 'scrub' | null>(null)
// Where on the handle it was grabbed, so it doesn't jump to sit under the pointer.
let grab = 0

const pct = (s: number) => `${props.duration > 0 ? Math.min(100, Math.max(0, (s / props.duration) * 100)) : 0}%`

function timeAt(e: PointerEvent): number {
  const r = bar.value!.getBoundingClientRect()
  return Math.min(1, Math.max(0, (e.clientX - r.left) / (r.width || 1))) * props.duration
}

function move(handle: 'start' | 'end', time: number) {
  const next = clampTrim({ ...range.value, [handle]: time }, props.duration, handle)
  range.value = next
  emit('seek', next[handle])
}

function down(e: PointerEvent, what: 'start' | 'end' | 'scrub') {
  if (!e.isPrimary || e.button !== 0) return
  e.preventDefault()
  ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
  dragging.value = what
  if (what === 'scrub') emit('seek', timeAt(e))
  else grab = timeAt(e) - range.value[what]
}
function drag(e: PointerEvent) {
  if (!dragging.value) return
  if (dragging.value === 'scrub') emit('seek', timeAt(e))
  else move(dragging.value, timeAt(e) - grab)
}
function up() {
  dragging.value = null
}

function key(e: KeyboardEvent, handle: 'start' | 'end') {
  const step = e.shiftKey ? 1 : 0.1
  const delta = e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -step : e.key === 'ArrowRight' || e.key === 'ArrowUp' ? step : 0
  if (e.key === 'Home') move(handle, 0)
  else if (e.key === 'End') move(handle, props.duration)
  else if (delta) move(handle, range.value[handle] + delta)
  else return
  e.preventDefault()
}

const handles = computed(() => [
  { id: 'start' as const, at: range.value.start, label: t('files.video.in'), edge: '-translate-x-full rounded-s-md' },
  { id: 'end' as const, at: range.value.end, label: t('files.video.out'), edge: 'rounded-e-md' }
])
</script>

<template>
  <div class="relative h-10 select-none px-3">
    <div
      ref="bar"
      class="relative h-full cursor-pointer touch-none rounded-md bg-elevated"
      @pointerdown="down($event, 'scrub')"
      @pointermove="drag"
      @pointerup="up"
      @pointercancel="up"
    >
      <!-- The kept clip. -->
      <div
        class="pointer-events-none absolute inset-y-0 border-y-2 border-primary bg-primary/15"
        :style="{ left: pct(range.start), width: `calc(${pct(range.end)} - ${pct(range.start)})` }"
      />
      <!-- Where a WebM cut really lands (its keyframe), when that is before the in point. -->
      <div
        v-if="cut !== null"
        class="pointer-events-none absolute inset-y-0 border-s-2 border-dashed border-warning"
        :style="{ left: pct(cut) }"
      />
      <div
        class="pointer-events-none absolute -inset-y-1 w-0.5 -translate-x-1/2 rounded-full bg-inverted"
        :style="{ left: pct(current) }"
      >
        <div class="absolute -top-1 left-1/2 size-2 -translate-x-1/2 rounded-full bg-inverted" />
      </div>
      <div
        v-for="h in handles"
        :key="h.id"
        role="slider"
        tabindex="0"
        :aria-label="h.label"
        :aria-valuemin="0"
        :aria-valuemax="Math.round(duration * 100) / 100"
        :aria-valuenow="Math.round(h.at * 100) / 100"
        :aria-valuetext="formatTime(h.at, true)"
        class="absolute inset-y-0 flex w-3 cursor-ew-resize items-center justify-center bg-primary text-inverted outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
        :class="h.edge"
        :style="{ left: pct(h.at) }"
        @pointerdown.stop="down($event, h.id)"
        @keydown="key($event, h.id)"
      >
        <!-- A wider invisible grip for fingers. -->
        <span class="absolute -inset-x-2 inset-y-0" />
        <span class="h-3 w-0.5 rounded-full bg-current opacity-70" />
      </div>
    </div>
  </div>
</template>
