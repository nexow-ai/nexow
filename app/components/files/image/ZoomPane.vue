<script setup lang="ts">
// A box that shows content of a known pixel size fitted, and lets the reader zoom (wheel,
// trackpad or touch pinch, buttons) and pan (drag) it. The image viewer puts an <img> in
// it; the editor its canvas, with `pan` off while a drawing tool owns the single-pointer
// drag (pinch and the middle button still zoom and pan).
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { Point } from '~/files/imageOps'
import { clampView, fitScale, fitView, panBy, wheelFactor, zoomTo, type ZoomView } from '~/files/zoomView'

const props = withDefaults(defineProps<{
  contentWidth: number
  contentHeight: number
  /** A single-pointer drag pans (off while a drawing tool is active). */
  pan?: boolean
  /** Inside a widget box: a plain wheel scrolls the page; ctrl/⌘ + wheel or a pinch zooms. */
  compact?: boolean
}>(), { pan: true, compact: false })

const emit = defineEmits<{
  /** A pinch began — a tool should drop the stroke the first finger started. */
  gesture: []
}>()

const { t } = useI18n({ useScope: 'global' })

const root = ref<HTMLElement | null>(null)
const box = ref({ w: 0, h: 0 })
const view = ref<ZoomView>({ scale: 1, x: 0, y: 0 })
// Fitted until the reader zooms or pans; a fitted view refits when the box or content resizes.
const fitted = ref(true)
const content = computed(() => ({ w: props.contentWidth, h: props.contentHeight }))
const fit = computed(() => fitScale(box.value, content.value))
const zoomed = computed(() => view.value.scale > fit.value * 1.001)
const canPan = computed(() => content.value.w * view.value.scale > box.value.w + 0.5
  || content.value.h * view.value.scale > box.value.h + 0.5)
const percent = computed(() => Math.round(view.value.scale * 100))

function refit() {
  fitted.value = true
  view.value = fitView(box.value, content.value)
}
function set(next: ZoomView) {
  fitted.value = false
  view.value = next
}
function zoomBy(factor: number, at?: Point) {
  const p = at ?? { x: box.value.w / 2, y: box.value.h / 2 }
  set(zoomTo(view.value, view.value.scale * factor, p, box.value, content.value))
}
function actualSize() {
  set(zoomTo(view.value, 1, { x: box.value.w / 2, y: box.value.h / 2 }, box.value, content.value))
}

let observer: ResizeObserver | null = null
onMounted(() => {
  observer = new ResizeObserver(([entry]) => {
    if (!entry) return
    box.value = { w: entry.contentRect.width, h: entry.contentRect.height }
    if (fitted.value) refit()
    else view.value = clampView(view.value, box.value, content.value)
  })
  if (root.value) observer.observe(root.value)
})
onBeforeUnmount(() => observer?.disconnect())
// New content (a crop, a rotation) starts fitted.
watch(content, refit)

function local(e: { clientX: number; clientY: number }): Point {
  const r = root.value!.getBoundingClientRect()
  return { x: e.clientX - r.left, y: e.clientY - r.top }
}

function onWheel(e: WheelEvent) {
  const pinch = e.ctrlKey || e.metaKey
  if (props.compact && !pinch) return
  e.preventDefault()
  zoomBy(wheelFactor(e.deltaY, e.deltaMode, pinch), local(e))
}

const pointers = new Map<number, Point>()
let drag: { from: Point; view: ZoomView } | null = null
let pinch: { dist: number; mid: Point; view: ZoomView } | null = null
const panning = ref(false)

function twoFingers() {
  const [a, b] = [...pointers.values()] as [Point, Point]
  return { dist: Math.hypot(a.x - b.x, a.y - b.y) || 1, mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } }
}

function onPointerDown(e: PointerEvent) {
  pointers.set(e.pointerId, local(e))
  if (pointers.size === 2) {
    drag = null
    pinch = { ...twoFingers(), view: view.value }
    emit('gesture')
    return
  }
  // The middle button pans under any tool.
  if (pointers.size === 1 && ((props.pan && e.button === 0) || e.button === 1)) {
    if (e.button === 1) e.preventDefault()
    drag = { from: local(e), view: view.value }
    panning.value = true
    root.value?.setPointerCapture(e.pointerId)
  }
}

function onPointerMove(e: PointerEvent) {
  if (!pointers.has(e.pointerId)) return
  pointers.set(e.pointerId, local(e))
  if (pinch && pointers.size >= 2) {
    const now = twoFingers()
    const zoomedView = zoomTo(pinch.view, pinch.view.scale * (now.dist / pinch.dist), pinch.mid, box.value, content.value)
    set(panBy(zoomedView, { x: now.mid.x - pinch.mid.x, y: now.mid.y - pinch.mid.y }, box.value, content.value))
  } else if (drag) {
    const p = local(e)
    set(panBy(drag.view, { x: p.x - drag.from.x, y: p.y - drag.from.y }, box.value, content.value))
  }
}

function onPointerUp(e: PointerEvent) {
  pointers.delete(e.pointerId)
  if (pointers.size < 2) pinch = null
  if (!pointers.size) {
    drag = null
    panning.value = false
  }
}

function onDoubleClick(e: MouseEvent) {
  if (!props.pan) return
  if (zoomed.value) refit()
  else zoomBy(Math.max(2, 1 / fit.value), local(e))
}

defineExpose({ fit: refit, view })
</script>

<template>
  <div
    ref="root"
    class="relative h-full w-full overflow-hidden select-none"
    :class="[pan && canPan ? (panning ? 'cursor-grabbing' : 'cursor-grab') : '']"
    :style="{ touchAction: compact && pan && !zoomed ? 'pan-x pan-y' : 'none' }"
    @wheel="onWheel"
    @pointerdown="onPointerDown"
    @pointermove="onPointerMove"
    @pointerup="onPointerUp"
    @pointercancel="onPointerUp"
    @dblclick="onDoubleClick"
  >
    <div
      class="absolute left-0 top-0 origin-top-left"
      :class="view.scale >= 3 ? '[image-rendering:pixelated]' : ''"
      :style="{
        width: `${contentWidth}px`,
        height: `${contentHeight}px`,
        transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})`
      }"
    >
      <slot :scale="view.scale" />
    </div>

    <div
      class="absolute bottom-2 right-2 z-10 flex items-center gap-0.5 rounded-md border border-default bg-default/90 p-0.5 shadow-sm backdrop-blur"
      :class="compact ? 'opacity-0 transition-opacity group-hover/fileviewer:opacity-100 focus-within:opacity-100' : ''"
      @pointerdown.stop
      @dblclick.stop
    >
      <UTooltip :text="t('files.image.zoomOut')">
        <UButton size="xs" color="neutral" variant="ghost" icon="i-lucide-zoom-out" :aria-label="t('files.image.zoomOut')" @click="zoomBy(1 / 1.5)" />
      </UTooltip>
      <UTooltip :text="t('files.image.actualSize')">
        <button
          type="button"
          class="min-w-11 rounded px-1 py-1 text-center text-[11px] tabular-nums text-muted hover:bg-elevated hover:text-default"
          :aria-label="t('files.image.actualSize')"
          @click="actualSize"
        >
          {{ percent }}%
        </button>
      </UTooltip>
      <UTooltip :text="t('files.image.zoomIn')">
        <UButton size="xs" color="neutral" variant="ghost" icon="i-lucide-zoom-in" :aria-label="t('files.image.zoomIn')" @click="zoomBy(1.5)" />
      </UTooltip>
      <UTooltip :text="t('files.image.fit')">
        <UButton size="xs" color="neutral" variant="ghost" icon="i-lucide-scan" :aria-label="t('files.image.fit')" :disabled="fitted" @click="refit" />
      </UTooltip>
    </div>
  </div>
</template>
