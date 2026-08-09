<script setup lang="ts">
// The webcam circle you drag around inside a widget while it is being recorded.
//
// WHY THIS IS REAL DOM AND NOT A CANVAS OVERLAY
// A widget take crops the capture track to `[data-widget-body]` with Region
// Capture, and Region Capture includes anything painted OVER its target. So this
// element is not a preview of the recording — it IS the recording's bubble. The
// compositor in useScreenRecorder deliberately skips its own canvas bubble for
// widget takes; drawing both would show two circles.
//
// The consequence to respect when editing: everything rendered here lands in the
// video. No hover states, no focus rings, no drag shadow, nothing that says
// "this is draggable". The cursor is the only affordance, and cursors are not
// captured.

const props = defineProps<{ widgetId: string }>()

const recorder = useScreenRecorder()
const { t } = useI18n({ useScope: 'global' })

/** Only for the widget this take is pointed at, and only while there's a feed. */
const shown = computed(() => {
  const target = recorder.target.value
  return recorder.recording.value
    && target.kind === 'widget'
    && target.widgetId === props.widgetId
    && recorder.cameraLive.value
    && !!recorder.cameraStream.value
})

const hostEl = ref<HTMLElement | null>(null)
const videoEl = ref<HTMLVideoElement | null>(null)
const dragging = ref(false)

// The widget body's own size, remeasured on resize — the frame every normalized
// coordinate here is relative to. A widget can be resized mid-recording, and the
// circle has to stay where it looks like it is rather than where it was in the
// old pixel grid.
const frame = ref({ width: 0, height: 0 })
let observer: ResizeObserver | null = null

function bodyEl(): HTMLElement | null {
  return hostEl.value?.parentElement ?? null
}

function measure() {
  const el = bodyEl()
  if (!el) return
  const rect = el.getBoundingClientRect()
  frame.value = { width: rect.width, height: rect.height }
}

// `bubbleIn` clamps for us, so a widget shrunk smaller than its own bubble still
// renders the circle inside the crop rather than half out of frame.
const placement = computed(() => recorder.bubbleIn(frame.value.width, frame.value.height))

const style = computed(() => ({
  left: `${placement.value.rect.x}px`,
  top: `${placement.value.rect.y}px`,
  width: `${placement.value.rect.width}px`,
  height: `${placement.value.rect.height}px`
}))

// Attaching the stream in a watcher rather than binding `:srcobject`: Vue has no
// prop for it, and the element is only in the DOM while `shown` is true.
watch([videoEl, () => recorder.cameraStream.value], ([el, stream]) => {
  if (!el) return
  if (el.srcObject !== stream) el.srcObject = stream
  if (stream) void el.play().catch(() => {})
}, { immediate: true })

watch(shown, (on) => {
  if (!on) return
  void nextTick(measure)
})

// Offset from the circle's centre to the pointer, so the bubble doesn't jump to
// centre itself under the cursor on the first move.
let grab = { dx: 0, dy: 0 }

function onPointerDown(e: PointerEvent) {
  if (e.button !== 0 && e.pointerType === 'mouse') return
  const el = bodyEl()
  if (!el) return
  measure()
  const rect = el.getBoundingClientRect()
  grab = {
    dx: e.clientX - (rect.left + placement.value.cx),
    dy: e.clientY - (rect.top + placement.value.cy)
  }
  dragging.value = true
  // Pointer capture alone is not enough here: the widget's sandbox iframe eats
  // pointer events the moment the cursor crosses it, which is most of the travel.
  // The shield below is what keeps the drag alive — same trick WidgetBox uses.
  ;(e.target as HTMLElement | null)?.setPointerCapture?.(e.pointerId)
  e.preventDefault()
  e.stopPropagation()
}

function onPointerMove(e: PointerEvent) {
  if (!dragging.value) return
  const el = bodyEl()
  if (!el) return
  const rect = el.getBoundingClientRect()
  if (!rect.width || !rect.height) return
  recorder.moveBubble(
    {
      x: (e.clientX - grab.dx - rect.left) / rect.width,
      y: (e.clientY - grab.dy - rect.top) / rect.height
    },
    rect.width,
    rect.height
  )
}

function onPointerUp() {
  if (!dragging.value) return
  dragging.value = false
  // Persist once, on release. `moveBubble` runs per pointermove and deliberately
  // does not touch storage.
  recorder.saveBubble()
}

/** Double-click steps the size; the recorder clamps and persists it. */
function onDoubleClick(e: MouseEvent) {
  e.preventDefault()
  e.stopPropagation()
  recorder.cycleBubbleSize()
  // A bigger circle can overflow the edge it was parked against.
  const el = bodyEl()
  if (el) {
    const rect = el.getBoundingClientRect()
    recorder.moveBubble(recorder.bubbleCentre.value, rect.width, rect.height)
  }
}

onMounted(() => {
  measure()
  const el = bodyEl()
  if (el && typeof ResizeObserver !== 'undefined') {
    observer = new ResizeObserver(measure)
    observer.observe(el)
  }
  window.addEventListener('pointermove', onPointerMove)
  window.addEventListener('pointerup', onPointerUp)
  window.addEventListener('pointercancel', onPointerUp)
})

onBeforeUnmount(() => {
  observer?.disconnect()
  observer = null
  window.removeEventListener('pointermove', onPointerMove)
  window.removeEventListener('pointerup', onPointerUp)
  window.removeEventListener('pointercancel', onPointerUp)
  // Never leave the element holding a track the recorder is trying to release.
  if (videoEl.value) videoEl.value.srcObject = null
})
</script>

<template>
  <div ref="hostEl" class="contents">
    <div
      v-if="shown"
      class="widget-camera-bubble absolute z-30 overflow-hidden rounded-full"
      :class="dragging ? 'cursor-grabbing' : 'cursor-grab'"
      :style="style"
      :aria-label="t('widget.cameraBubble')"
      role="img"
      @pointerdown="onPointerDown"
      @dblclick="onDoubleClick"
      @contextmenu.stop.prevent
    >
      <video
        ref="videoEl"
        class="h-full w-full object-cover"
        autoplay
        muted
        playsinline
      />
    </div>

    <!-- Gesture shield: a full-screen layer above every widget iframe, so the
         drag keeps receiving pointer events once the cursor leaves the circle.
         Teleported to body for the same reason WidgetBox teleports its own. -->
    <Teleport to="body">
      <div v-if="dragging" class="fixed inset-0 z-[100] cursor-grabbing" />
    </Teleport>
  </div>
</template>

<style scoped>
/* The same ring the canvas compositor strokes on the dashboard bubble, so the
   two recordings look like one feature. An inset shadow rather than a border:
   a border would shrink the video inside the circle. */
.widget-camera-bubble {
  box-shadow: inset 0 0 0 2px rgb(255 255 255 / 0.78);
  touch-action: none;
}
</style>
