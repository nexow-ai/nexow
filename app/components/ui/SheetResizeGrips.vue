<script setup lang="ts">
// The resize grips of a MAXIMIZED surface — a side panel expanded into a sheet, or
// a canvas widget in full screen. They fill their (positioned) parent, which is the
// sheet's own box, and write the size to useSheetSize; the sheet's CSS does the rest.
//
// The sheet stays CENTRED, so an edge moves with its mirror: dragging the right
// edge 10px out makes the sheet 20px wider, and the edge stays under the pointer.
//
// While dragging, a full-screen layer above everything keeps pointer events flowing
// to `window` — the same shield as UiPanelResizeHandle. Without it the widget iframe
// inside the sheet swallows the pointer the moment the edge is dragged INWARDS (which
// is the whole gesture here) and the drag dies on its first frame.
import type { SheetSize } from '~/composables/ui-chrome/useSheetSize'

type Edge = 'top' | 'right' | 'bottom' | 'left' | 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right'

const props = defineProps<{
  /** useSheetSize key of the surface these grips resize. */
  sizeKey: string
}>()

const emit = defineEmits<{
  /** True for the length of a drag — the host drops its geometry transition. */
  resizing: [active: boolean]
}>()

const { t } = useI18n({ useScope: 'global' })
const { sizeFor, setSize, resetSize } = useSheetSize()
const uiZoom = useUiZoomFactor()

/** Arrow-key step, in layout px (the size changes by twice that: both sides move). */
const KEY_STEP = 16

interface GripDef {
  edge: Edge
  /** -1 / 0 / 1: which way the pointer travels to GROW the sheet on each axis. */
  sx: number
  sy: number
  labelKey: string
  cursor: string
  /** Edges are in the tab order (right + bottom reach every size); the rest are pointer-only. */
  tabbable: boolean
  orientation?: 'horizontal' | 'vertical'
  class: string
}

const GRIPS: GripDef[] = [
  { edge: 'top', sx: 0, sy: -1, labelKey: 'widget.resizeTop', cursor: 'cursor-row-resize', tabbable: false, orientation: 'horizontal', class: 'inset-x-0 top-0 h-3 -translate-y-1/2' },
  { edge: 'right', sx: 1, sy: 0, labelKey: 'widget.resizeRight', cursor: 'cursor-col-resize', tabbable: true, orientation: 'vertical', class: 'inset-y-0 right-0 w-3 translate-x-1/2' },
  { edge: 'bottom', sx: 0, sy: 1, labelKey: 'widget.resizeBottom', cursor: 'cursor-row-resize', tabbable: true, orientation: 'horizontal', class: 'inset-x-0 bottom-0 h-3 translate-y-1/2' },
  { edge: 'left', sx: -1, sy: 0, labelKey: 'widget.resizeLeft', cursor: 'cursor-col-resize', tabbable: false, orientation: 'vertical', class: 'inset-y-0 left-0 w-3 -translate-x-1/2' },
  { edge: 'top-left', sx: -1, sy: -1, labelKey: 'widget.resizeTopLeft', cursor: 'cursor-nwse-resize', tabbable: false, class: 'left-0 top-0 size-5 -translate-x-1/2 -translate-y-1/2' },
  { edge: 'top-right', sx: 1, sy: -1, labelKey: 'widget.resizeTopRight', cursor: 'cursor-nesw-resize', tabbable: false, class: 'right-0 top-0 size-5 translate-x-1/2 -translate-y-1/2' },
  { edge: 'bottom-left', sx: -1, sy: 1, labelKey: 'widget.resizeBottomLeft', cursor: 'cursor-nesw-resize', tabbable: false, class: 'bottom-0 left-0 size-5 -translate-x-1/2 translate-y-1/2' },
  { edge: 'bottom-right', sx: 1, sy: 1, labelKey: 'widget.resizeBottomRight', cursor: 'cursor-nwse-resize', tabbable: false, class: 'bottom-0 right-0 size-5 translate-x-1/2 translate-y-1/2' }
]

/** The viewport in LAYOUT px — the space the sheet's width/height are read in. The
 *  app zoom lives on <html>, so innerWidth and clientX are in unzoomed px (see
 *  useUiZoomFactor). */
function viewport() {
  const z = uiZoom.value || 1
  return { w: window.innerWidth / z, h: window.innerHeight / z }
}

/** The size the sheet has right now, a `null` (fill) axis read as the viewport's. */
function currentSize(): { w: number; h: number } {
  const vp = viewport()
  const size: SheetSize | null = sizeFor(props.sizeKey)
  return {
    w: Math.min(size?.w ?? vp.w, vp.w),
    h: Math.min(size?.h ?? vp.h, vp.h)
  }
}

const active = ref<GripDef | null>(null)
let startX = 0
let startY = 0
let startSize = { w: 0, h: 0 }

// rAF-coalesced like UiPanelResizeHandle: every write resizes the sheet, and with
// it the iframe it hosts — one relayout per frame is all a drag needs.
let raf: number | null = null
let pending: { w: number; h: number } | null = null

function flush() {
  raf = null
  if (!pending) return
  setSize(props.sizeKey, pending, viewport())
  pending = null
}

function onMove(e: PointerEvent) {
  const grip = active.value
  if (!grip) return
  const z = uiZoom.value || 1
  pending = {
    w: startSize.w + 2 * grip.sx * ((e.clientX - startX) / z),
    h: startSize.h + 2 * grip.sy * ((e.clientY - startY) / z)
  }
  if (raf == null) raf = requestAnimationFrame(flush)
}

function stop() {
  if (!active.value) return
  // End on the exact release position, not on the last coalesced frame.
  if (raf != null) {
    cancelAnimationFrame(raf)
    flush()
  }
  active.value = null
  emit('resizing', false)
  window.removeEventListener('pointermove', onMove)
  window.removeEventListener('pointerup', stop)
  window.removeEventListener('pointercancel', stop)
}

function onPointerDown(e: PointerEvent, grip: GripDef) {
  if (e.button != null && e.button !== 0) return
  e.preventDefault()
  startX = e.clientX
  startY = e.clientY
  startSize = currentSize()
  active.value = grip
  emit('resizing', true)
  window.addEventListener('pointermove', onMove)
  window.addEventListener('pointerup', stop)
  window.addEventListener('pointercancel', stop)
}

function onKeydown(e: KeyboardEvent, grip: GripDef) {
  const dx = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0
  const dy = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0
  if ((!dx || !grip.sx) && (!dy || !grip.sy)) return
  e.preventDefault()
  e.stopPropagation()
  const size = currentSize()
  setSize(props.sizeKey, {
    w: size.w + 2 * KEY_STEP * grip.sx * dx,
    h: size.h + 2 * KEY_STEP * grip.sy * dy
  }, viewport())
}

onBeforeUnmount(stop)
</script>

<template>
  <div class="sheet-grips pointer-events-none absolute inset-0 z-30">
    <div
      v-for="grip in GRIPS"
      :key="grip.edge"
      class="sheet-grip pointer-events-auto absolute flex touch-none items-center justify-center"
      :class="[grip.class, grip.cursor, active?.edge === grip.edge ? 'sheet-grip--active' : '']"
      role="separator"
      :aria-orientation="grip.orientation"
      :aria-label="t(grip.labelKey)"
      :data-sheet-grip="grip.edge"
      :tabindex="grip.tabbable ? 0 : -1"
      @pointerdown.stop="onPointerDown($event, grip)"
      @dblclick.stop="resetSize(sizeKey)"
      @click.stop
      @keydown="onKeydown($event, grip)"
    >
      <span
        class="sheet-grip-mark"
        :class="grip.orientation === 'horizontal' ? 'h-[3px] w-8' : grip.orientation === 'vertical' ? 'h-8 w-[3px]' : 'size-[7px]'"
      />
    </div>

    <Teleport to="body">
      <div v-if="active" class="sheet-grip-shield fixed inset-0 z-[100]" :class="active.cursor" />
    </Teleport>
  </div>
</template>

<style scoped>
/* Same language as a canvas widget's grips: invisible at rest, a slim accent pill
   under the pointer or the keyboard focus. */
.sheet-grip-mark {
  display: block;
  border-radius: 9999px;
  background: color-mix(in oklch, var(--ui-text-dimmed) 55%, transparent);
  opacity: 0;
  transition: opacity 0.15s ease, background-color 0.15s ease;
}

.sheet-grip:focus-visible {
  outline: none;
}

.sheet-grip:hover .sheet-grip-mark,
.sheet-grip:focus-visible .sheet-grip-mark,
.sheet-grip--active .sheet-grip-mark {
  opacity: 1;
  background: var(--ui-primary);
}

/* Touch has no hover: keep the grips visible there. */
@media (pointer: coarse) {
  .sheet-grip-mark {
    opacity: 0.55;
  }
}

/* A phone-width viewport is at or under the smallest sheet: nothing to resize. */
@media (max-width: 480px) {
  .sheet-grips {
    display: none;
  }
}

@media (prefers-reduced-motion: reduce) {
  .sheet-grip-mark {
    transition: none;
  }
}
</style>
