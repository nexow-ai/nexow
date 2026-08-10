<script setup lang="ts">
// The webcam circle you drag around while a recording is running. THE bubble —
// there is no second, canvas-composited one.
//
// WHY THIS IS REAL DOM AND NOT DRAWN INTO THE ENCODE
// A take is a `getDisplayMedia` capture of this tab, usually cropped with Region
// Capture to one element (the dashboard canvas, or one widget's body). Region
// Capture includes anything painted OVER its target, so this element is not a
// preview of the recording — it IS the recording's bubble. That is what makes it
// draggable at all: compositing a second copy into the canvas would show two
// circles, one of which the user could not move.
//
// Mount it INSIDE whatever the take crops to, as a child of a positioned
// element. It measures its own parent, and every coordinate it stores is a
// fraction of that parent, so a resize mid-take moves the circle with the frame.
//
// The consequence to respect when editing: everything rendered here lands in the
// video. No hover states, no focus rings, no drag shadow, nothing that says
// "this is draggable". The cursor is the only affordance, and cursors are not
// captured.

const recorder = useScreenRecorder()
const { t } = useI18n({ useScope: 'global' })

/** The caller has already decided this is the right surface; we only need a feed. */
const shown = computed(() =>
  recorder.recording.value && recorder.cameraLive.value && !!recorder.cameraStream.value)

const hostEl = ref<HTMLElement | null>(null)
const videoEl = ref<HTMLVideoElement | null>(null)
const dragging = ref(false)

// The parent's own size, remeasured on resize — the frame every normalized
// coordinate here is relative to. A widget (or the window) can be resized
// mid-recording, and the circle has to stay where it looks like it is rather
// than where it was in the old pixel grid.
const frame = ref({ width: 0, height: 0 })
let observer: ResizeObserver | null = null

/** The cropped surface this circle lives in. `display:contents` on the host
 *  means the parent element is the one that generates the box. */
function frameEl(): HTMLElement | null {
  return hostEl.value?.parentElement ?? null
}

function measure() {
  const el = frameEl()
  if (!el) return
  const rect = el.getBoundingClientRect()
  frame.value = { width: rect.width, height: rect.height }
}

// `bubbleIn` clamps for us, so a frame shrunk smaller than its own bubble still
// renders the circle inside the crop rather than half out of it.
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
  const el = frameEl()
  if (!el) return
  measure()
  const rect = el.getBoundingClientRect()
  grab = {
    dx: e.clientX - (rect.left + placement.value.cx),
    dy: e.clientY - (rect.top + placement.value.cy)
  }
  dragging.value = true
  // Pointer capture alone is not enough here: a widget's sandbox iframe eats
  // pointer events the moment the cursor crosses it, which is most of the travel
  // on a canvas full of widgets. The shield below is what keeps the drag alive —
  // the same trick WidgetBox uses for its own drags.
  ;(e.target as HTMLElement | null)?.setPointerCapture?.(e.pointerId)
  e.preventDefault()
  e.stopPropagation()
}

function onPointerMove(e: PointerEvent) {
  if (!dragging.value) return
  const el = frameEl()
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
  const el = frameEl()
  if (el) {
    const rect = el.getBoundingClientRect()
    recorder.moveBubble(recorder.bubbleCentre.value, rect.width, rect.height)
  }
}

onMounted(() => {
  measure()
  const el = frameEl()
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
      class="capture-camera-bubble absolute z-30 overflow-hidden rounded-full"
      :class="dragging ? 'cursor-grabbing' : 'cursor-grab'"
      :style="style"
      :aria-label="t('capture.hud.cameraBubble')"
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
/* An inset shadow rather than a border: a border would shrink the video inside
   the circle. Deliberately identical whether idle or dragging — this ring is in
   the recorded frame, so it must not react to the pointer. */
.capture-camera-bubble {
  box-shadow: inset 0 0 0 2px rgb(255 255 255 / 0.78);
  touch-action: none;
}
</style>
