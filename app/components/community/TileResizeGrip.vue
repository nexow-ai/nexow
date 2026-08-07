<script setup lang="ts">
// Bottom-right sizing grip for span-grid tiles. Three ways to resize, because
// dragging alone can't reach every size — a tile in the last column or the last
// visible row has this grip against the window edge, and there is no room left
// to drag outwards:
//
//   drag        pointer-captured, emitting live deltas; the host snaps the span
//   tap         pointerup without movement → cycle small → medium → large
//   arrow keys  nudge one axis at a time once the grip has focus
//
// pointerdown is stopped so the tile's own click/navigation never fires from a
// resize, and `resize-end` carries whether the pointer actually moved.
const emit = defineEmits<{
  'resize-start': [origin: HTMLElement]
  'resize': [delta: { dx: number, dy: number }]
  'resize-end': [commit: boolean]
  'tap': []
  'step': [delta: { dx: number, dy: number }]
}>()

const { t } = useI18n({ useScope: 'global' })

const active = ref(false)
let startX = 0
let startY = 0
let moved = false

function onPointerDown(event: PointerEvent) {
  if (event.pointerType === 'mouse' && event.button !== 0) return
  const el = event.currentTarget as HTMLElement
  try { el.setPointerCapture(event.pointerId) } catch {}
  active.value = true
  moved = false
  startX = event.clientX
  startY = event.clientY
  emit('resize-start', el)
}

function onPointerMove(event: PointerEvent) {
  if (!active.value) return
  const dx = event.clientX - startX
  const dy = event.clientY - startY
  if (Math.abs(dx) > 3 || Math.abs(dy) > 3) moved = true
  emit('resize', { dx, dy })
}

function onPointerUp() {
  if (!active.value) return
  active.value = false
  emit('resize-end', moved)
  // A press that never moved is a tap, not an abandoned drag: step the size.
  if (!moved) emit('tap')
}

// The pointer was taken away (scroll takeover, tab switch) — abandon the drag
// without treating it as a tap.
function onPointerCancel() {
  if (!active.value) return
  active.value = false
  emit('resize-end', false)
}

const STEPS: Record<string, { dx: number, dy: number }> = {
  ArrowRight: { dx: 1, dy: 0 },
  ArrowLeft: { dx: -1, dy: 0 },
  ArrowDown: { dx: 0, dy: 1 },
  ArrowUp: { dx: 0, dy: -1 }
}

function onKeydown(event: KeyboardEvent) {
  const step = STEPS[event.key]
  if (step) {
    event.preventDefault()
    event.stopPropagation()
    emit('step', step)
    return
  }
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault()
    event.stopPropagation()
    emit('tap')
  }
}
</script>

<template>
  <UTooltip :text="t('community.explore.resizeTileHint')">
    <button
      type="button"
      class="tile-grip flex size-6 cursor-nwse-resize touch-none items-center justify-center rounded-md bg-black/55 text-white backdrop-blur-sm transition-opacity"
      :class="active ? 'tile-grip--active' : ''"
      :aria-label="t('community.explore.resizeTile')"
      @pointerdown.stop.prevent="onPointerDown"
      @pointermove="onPointerMove"
      @pointerup="onPointerUp"
      @pointercancel="onPointerCancel"
      @keydown="onKeydown"
      @click.stop.prevent
    >
      <UIcon name="i-lucide-move-diagonal-2" class="size-3.5" />
    </button>
  </UTooltip>
</template>

<style scoped>
/* Hosts fade the grip in on tile hover/focus; keep it visible mid-drag and
   always reachable on touch, where there is no hover. */
.tile-grip--active {
  opacity: 1 !important;
}

@media (pointer: coarse) {
  .tile-grip {
    opacity: 1 !important;
  }
}
</style>
