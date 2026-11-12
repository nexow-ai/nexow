<script setup lang="ts">
// The crop rectangle, drawn in image pixels inside the zoomed content: drag inside it to
// move, a handle to resize, anywhere else to draw a new one. Handles are counter-scaled so
// they stay finger-sized at any zoom.
import { computed, ref } from 'vue'
import type { CropHandle, Point, Rect, Size } from '~/files/imageOps'
import { rectFromDrag, resizeRect } from '~/files/imageOps'

const props = defineProps<{
  rect: Rect
  bounds: Size
  ratio: number | null
  /** The zoom's scale: screen pixels per image pixel. */
  scale: number
}>()
const emit = defineEmits<{ 'update:rect': [rect: Rect] }>()

const root = ref<HTMLElement | null>(null)
let drag: { id: number; handle: CropHandle | 'new'; from: Point; start: Rect } | null = null

const HANDLES: { id: CropHandle; x: number; y: number; cursor: string }[] = [
  { id: 'nw', x: 0, y: 0, cursor: 'nwse-resize' },
  { id: 'n', x: 0.5, y: 0, cursor: 'ns-resize' },
  { id: 'ne', x: 1, y: 0, cursor: 'nesw-resize' },
  { id: 'e', x: 1, y: 0.5, cursor: 'ew-resize' },
  { id: 'se', x: 1, y: 1, cursor: 'nwse-resize' },
  { id: 's', x: 0.5, y: 1, cursor: 'ns-resize' },
  { id: 'sw', x: 0, y: 1, cursor: 'nesw-resize' },
  { id: 'w', x: 0, y: 0.5, cursor: 'ew-resize' }
]
const px = computed(() => 1 / Math.max(props.scale, 1e-6))

function toImage(e: PointerEvent): Point {
  const r = root.value!.getBoundingClientRect()
  return {
    x: ((e.clientX - r.left) / (r.width || 1)) * props.bounds.w,
    y: ((e.clientY - r.top) / (r.height || 1)) * props.bounds.h
  }
}

function start(e: PointerEvent, handle: CropHandle | 'new') {
  if (!e.isPrimary || e.button !== 0) return
  e.preventDefault()
  ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
  drag = { id: e.pointerId, handle, from: toImage(e), start: { ...props.rect } }
}

function move(e: PointerEvent) {
  if (!drag || e.pointerId !== drag.id) return
  const p = toImage(e)
  emit('update:rect', drag.handle === 'new'
    ? rectFromDrag(drag.from, p, props.ratio, props.bounds)
    : resizeRect(drag.start, drag.handle, { x: p.x - drag.from.x, y: p.y - drag.from.y }, props.ratio, props.bounds))
}

function end(e: PointerEvent) {
  if (!drag || e.pointerId !== drag.id) return
  // A click (not a drag) outside the rectangle keeps the crop you had.
  if (drag.handle === 'new' && (props.rect.w < 4 * px.value || props.rect.h < 4 * px.value)) emit('update:rect', drag.start)
  drag = null
}

/** A pinch started: put the rectangle back where the first finger found it. */
function cancel() {
  if (drag) emit('update:rect', drag.start)
  drag = null
}
defineExpose({ cancel })
</script>

<template>
  <div
    ref="root"
    class="absolute inset-0 cursor-crosshair touch-none"
    @pointerdown.self="start($event, 'new')"
    @pointermove="move"
    @pointerup="end"
    @pointercancel="end"
  >
    <div
      class="absolute cursor-move"
      :style="{
        left: `${rect.x}px`,
        top: `${rect.y}px`,
        width: `${rect.w}px`,
        height: `${rect.h}px`,
        boxShadow: '0 0 0 100000px rgb(0 0 0 / 0.5)',
        outline: `${1.5 * px}px solid white`
      }"
      @pointerdown.self="start($event, 'move')"
    >
      <!-- Thirds, the usual composition guide. -->
      <div class="pointer-events-none absolute inset-0 opacity-50">
        <div v-for="f in [1 / 3, 2 / 3]" :key="`v${f}`" class="absolute inset-y-0 bg-white" :style="{ left: `${f * 100}%`, width: `${px}px` }" />
        <div v-for="f in [1 / 3, 2 / 3]" :key="`h${f}`" class="absolute inset-x-0 bg-white" :style="{ top: `${f * 100}%`, height: `${px}px` }" />
      </div>
      <div
        v-for="h in HANDLES"
        :key="h.id"
        class="absolute flex items-center justify-center"
        :style="{
          left: `${h.x * 100}%`,
          top: `${h.y * 100}%`,
          width: `${28 * px}px`,
          height: `${28 * px}px`,
          transform: 'translate(-50%, -50%)',
          cursor: h.cursor
        }"
        @pointerdown="start($event, h.id)"
      >
        <div
          class="pointer-events-none rounded-full bg-white shadow"
          :style="{ width: `${12 * px}px`, height: `${12 * px}px`, outline: `${1 * px}px solid rgb(0 0 0 / 0.4)` }"
        />
      </div>
    </div>
  </div>
</template>
