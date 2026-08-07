<script setup lang="ts">
// A resize target on a side panel's left edge (the seam between the canvas and
// the panel). The parent renders it with v-if="panelResizable". Panels live on
// the right, so dragging the grip leftwards widens the panel; width is clamped +
// persisted by usePanelBehavior.setWidth.
//
// While dragging, a full-screen layer above the widget iframes keeps pointer
// events flowing to `window` — without it the iframes swallow the pointer the
// moment the cursor leaves the panel, which felt like the drag "losing focus".
const props = defineProps<{ panelId: string }>()
const { widthFor, setWidth, isResizing } = usePanelBehavior()

const dragging = ref(false)
let startX = 0
let startWidth = 0

// rAF-coalesced like useWidgetDrag.ts: high-rate pointer devices can fire several
// moves per frame, and each write cascades into the whole app column's layout
// (AppWorkspace margin, header ResizeObserver) — one write per frame is enough.
let resizeRaf: number | null = null
let pendingWidth: number | null = null

function flush() {
  resizeRaf = null
  if (pendingWidth == null) return
  setWidth(props.panelId, pendingWidth)
  pendingWidth = null
}

function onMove(e: PointerEvent) {
  pendingWidth = startWidth - (e.clientX - startX)
  if (resizeRaf == null) resizeRaf = requestAnimationFrame(flush)
}

function stop() {
  if (!dragging.value) return
  // Apply the final width synchronously so the gesture ends on the exact release
  // position, not the last frame's coalesced value.
  if (resizeRaf != null) {
    cancelAnimationFrame(resizeRaf)
    flush()
  }
  dragging.value = false
  isResizing.value = false
  window.removeEventListener('pointermove', onMove)
  window.removeEventListener('pointerup', stop)
  window.removeEventListener('pointercancel', stop)
}

function onPointerDown(e: PointerEvent) {
  e.preventDefault()
  startX = e.clientX
  startWidth = widthFor(props.panelId)
  dragging.value = true
  isResizing.value = true
  window.addEventListener('pointermove', onMove)
  window.addEventListener('pointerup', stop)
  window.addEventListener('pointercancel', stop)
}

onBeforeUnmount(stop)
</script>

<template>
  <div
    class="group absolute inset-y-0 left-0 z-10 flex w-4 cursor-col-resize touch-none items-center justify-start"
    role="separator"
    aria-orientation="vertical"
    @pointerdown="onPointerDown"
  >
    <UIcon
      name="i-lucide-grip-vertical"
      class="size-3.5 -translate-x-1.5 transition-colors"
      :class="dragging ? 'text-default' : 'text-dimmed group-hover:text-muted'"
    />
  </div>

  <Teleport to="body">
    <div v-if="dragging" class="fixed inset-0 z-[100] cursor-col-resize" />
  </Teleport>
</template>
