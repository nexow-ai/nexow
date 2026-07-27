<script setup lang="ts">
// Bottom-right resize grip for span-grid tiles. Pointer-captured drag emitting
// live deltas; the host computes the snapped span. pointerdown is stopped so
// the tile's own click/navigation never fires from a resize, and `resize-end`
// carries whether the pointer actually moved (a commit) or was just a tap.
const emit = defineEmits<{
  'resize-start': [origin: HTMLElement]
  'resize': [delta: { dx: number, dy: number }]
  'resize-end': [commit: boolean]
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
}
</script>

<template>
  <button
    type="button"
    class="tile-grip flex size-6 cursor-nwse-resize touch-none items-center justify-center rounded-md bg-black/55 text-white backdrop-blur-sm transition-opacity"
    :class="active ? 'tile-grip--active' : ''"
    :aria-label="t('community.explore.resizeTile')"
    @pointerdown.stop.prevent="onPointerDown"
    @pointermove="onPointerMove"
    @pointerup="onPointerUp"
    @pointercancel="onPointerUp"
    @click.stop.prevent
  >
    <UIcon name="i-lucide-move-diagonal-2" class="size-3.5" />
  </button>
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
